import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transformSync} from 'esbuild';
import {Telegraf, Markup, Telegram} from 'telegraf';
import {callbackQuery} from 'telegraf/filters';
import {DatabaseSync} from 'node:sqlite';

const src = readFileSync(new URL('../src/telegram_api/telegram.ts',import.meta.url),'utf8');
const code = transformSync(src.slice(src.indexOf('const COMMANDS ='),src.indexOf('export async function initTelegramBotCommands')).replace('export function','function'),{loader:'ts'}).code;
const addr = 'one_two@example.invalid';
const person = {id:31,is_bot:false,first_name:'Test'};
const info = {id:42,is_bot:true,first_name:'Bot',username:'test_bot'};
const chat = {id:31,type:'private'};
const now = () => Math.floor(Date.now()/1000);
function fixture(t) {
    const state = {list:['old','good'],writes:0,events:[],claimed:false,batches:0};
    const sql = new DatabaseSync(':memory:');
    t.after(()=>sql.close());
    sql.exec(`CREATE TABLE address(id INTEGER PRIMARY KEY,name TEXT);
      INSERT INTO address VALUES(2,'${addr}'),(3,'other@example.invalid');
      CREATE TABLE raw_mails(id INTEGER PRIMARY KEY,address TEXT,raw TEXT,created_at TEXT);
      INSERT INTO raw_mails VALUES(1,'${addr}','first',''),(2,'${addr}','second',''),(3,'other@example.invalid','other','');
      CREATE TABLE address_sender(address TEXT); CREATE TABLE users_address(address_id INTEGER);`);
    const db = {
        withSession(mode){assert.equal(mode,'first-primary');return db},
        prepare(q){return {bind(...values){return {run:()=>sql.prepare(q).run(...values),first:()=>sql.prepare(q).get(...values)}}}},
        batch(ops){state.batches++;sql.exec('BEGIN');try{
            const r=ops.map(op=>({success:true,meta:op.run()}));sql.exec('COMMIT');return r;
        }catch(e){sql.exec('ROLLBACK');throw e}}
    };
    const KV = {get:key=>key==='settings'?{}:[...state.list],put:(k,v)=>{state.writes++;state.list=JSON.parse(v)}};
    const env = {DB:db,KV,ENABLE_USER_DELETE_EMAIL:true};
    const deps = {Telegraf,Markup,callbackQuery,CONSTANTS:{TG_KV_PREFIX:'tg',TG_KV_SETTINGS_KEY:'settings'},
        getJsonObjectValue:()=>info,getDomains:()=>['example.invalid','two.example.invalid'],getStringValue:()=>'',getBooleanValue:Boolean,
        Jwt:{verify:async token=>{if(token==='unknown')throw Error();return {address:addr,address_id:token==='old'?1:2}}},
        mailSecurityAddressIdentity:async (_,p)=>{if(state.outage && p.address_id===2)throw Error('offline');
            return !!sql.prepare('SELECT id FROM address WHERE name=? AND id=?').get(p.address,p.address_id)},
        parseMail:async ({rawEmail})=>({mail:rawEmail}),pruneDeletedTelegramCredential:async()=>{}
    };
    const bot = Function(...Object.keys(deps),code+';return newTelegramBot')(...Object.values(deps))({env},'fixture');
    t.mock.method(Telegram.prototype,'callApi',async function(method,params){
        state.events.push({method,...params});
        if(method==='deleteMessage'){
            if(state.claimed||state.reject||this.webhookReply) return false;
            state.claimed=true;
        }
        return true;
    });
    state.sql=sql;state.env=env;
    state.cmd=async text=>bot.handleUpdate({update_id:1,message:{message_id:5,chat,from:person,date:now(),text,
        entities:[{type:'bot_command',offset:0,length:text.split(' ')[0].length}]}});
    state.click=async (data,age=0,from=person)=>bot.handleUpdate({update_id:2,callback_query:{id:'q',data,from,
        message:{message_id:6,chat,from:info,date:now()-age,text:state.events[0]?.text}}});
    return state;
}
test('outage aborts cleanup, unverifiable credentials survive, both names work',async t=>{
    const x=fixture(t);x.list.push('unknown');x.outage=true;await x.cmd('/clean');
    assert.equal(x.writes,0);x.outage=false;await x.cmd('/cleaninvalidadress');
    assert.deepEqual(x.list,['good','unknown']);await x.cmd('/clean');assert.equal(x.writes,1);
});
test('help, default address skips stale entry, compact and legacy pagination',async t=>{
    const x=fixture(t);
    for(const cmd of ['/help','/start']){await x.cmd(cmd);assert.match(x.events.at(-1).text,/\/clean　/)}
    for(const cmd of ['/mail','/mails '+addr]){
        await x.cmd(cmd);const last=x.events.at(-1);assert.equal(last.text,'second');
        assert.equal(last.reply_markup.inline_keyboard[0][0].callback_data,'m:2:1');
    }
    for(const data of ['m:2:1','mail_'+addr+'_1']){
        await x.click(data);assert.equal(x.events.at(-2).text,'first');
    }
    x.list=[];await x.click('m:2:0');assert.equal(x.events.at(-1).method,'answerCallbackQuery');
});
for(const scenario of ['cancel','expired','foreign','recreated','unbound','disabled','reject','outage','confirm','rollback']){
    test('delete '+scenario,async t=>{
        const x=fixture(t);await x.cmd('/delete '+addr);
        assert.equal(x.batches,0);assert.equal(x.events[0].reply_markup.inline_keyboard[0][1].callback_data,'del:2');
        if(scenario==='cancel')await x.click('cancel');
        if(scenario==='recreated')x.sql.exec('UPDATE address SET id=4 WHERE id=2');
        if(scenario==='unbound')x.list=[];
        if(scenario==='disabled')x.env.ENABLE_USER_DELETE_EMAIL=false;
        if(scenario==='rollback')x.sql.exec('DROP TABLE users_address');
        x.reject=scenario==='reject';x.outage=scenario==='outage';
        await x.click('del:2',scenario==='expired'?120:0,scenario==='foreign'?{...person,id:55}:person);
        if(scenario==='confirm')await x.click('del:2');
        assert.equal(x.batches,['confirm','rollback'].includes(scenario)?1:0);
        assert.equal(x.sql.prepare('SELECT count(*) n FROM raw_mails').get().n,scenario==='confirm'?1:3);
        assert.equal(x.sql.prepare('SELECT count(*) n FROM address').get().n,scenario==='confirm'?1:2);
    });
}
test('address never writes, membership change aborts cleanup, no inbox without a binding',async t=>{
    const x=fixture(t);
    await x.cmd('/address');
    assert.match(x.events.at(-1).text,/one_two/);
    assert.equal(x.writes,0);
    const get=x.env.KV.get;let count=0;
    x.env.KV.get=k=>k==='settings'?{}:++count===1?get(k):['good','new'];
    await x.cmd('/clean');assert.equal(x.writes,0);
    x.env.KV.get=get;x.list=[];
    await x.cmd('/mail');assert.match(x.events.at(-1).text,/bind/);
    await x.cmd('/delete '+addr);assert.equal(x.events.at(-1).reply_markup,undefined);
});
test('short help, same menu order, dynamic domains and read-only shortcuts',async t=>{
    const x=fixture(t);
    await x.cmd('/start');await x.cmd('/help');
    const msg=x.events[0];
    assert.equal(msg.text,x.events[1].text);
    assert.equal(msg.parse_mode,'HTML');
    assert.ok(msg.text.includes('example.invalid · two.example.invalid'));
    assert.ok(msg.text.includes('<code>/new hello@example.invalid</code>'));
    assert.doesNotMatch(msg.text,/cleaninvalidadress|\/mails|mini app|\["/);
    assert.deepEqual(msg.text.match(/^\/\w+/gm),['/new','/address','/mail','/bind','/unbind','/clean','/help','/delete']);
    const [mail,addresses]=msg.reply_markup.inline_keyboard[0];
    await x.click(mail.callback_data);assert.equal(x.events.at(-1).text,'second');
    await x.click(addresses.callback_data);assert.ok(x.events.at(-1).text.includes(addr));
    assert.equal(x.writes,0);assert.equal(x.batches,0);
    assert.ok(!x.events.some(e=>e.method==='editMessageText'));
});
test('shortcuts reject foreign users and re-read current bindings',async t=>{
    const x=fixture(t);await x.cmd('/help');
    for(const action of ['quick:address','quick:mail']){
        await x.click(action,0,{...person,id:99});
        assert.equal(x.events.at(-1).method,'answerCallbackQuery');
    }
    x.list=[];
    for(const action of ['quick:address','quick:mail']){
        await x.click(action);assert.match(x.events.at(-1).text,/bind/);
    }
    x.list=['good'];x.outage=true;
    await x.click('quick:mail');assert.match(x.events.at(-1).text,/稍后/);
    assert.equal(x.writes,0);
});
