
import { Context } from "hono";
import { Telegraf, Context as TgContext, Markup } from "telegraf";
import { callbackQuery } from "telegraf/filters";

import { CONSTANTS } from "../constants";
import { Jwt } from "hono/utils/jwt";
import { mailSecurityAddressIdentity } from "../mail-security";
import { getBooleanValue, getDomains, getJsonObjectValue, getStringValue } from '../utils';
import { TelegramSettings } from "./settings";
import { bindTelegramAddress, pruneDeletedTelegramCredential, tgUserNewAddress, unbindTelegramAddress, telegramOwnsCurrentAddress } from "./common";
import { commonParseMail } from "../common";
import { UserFromGetMe } from "telegraf/types";


const COMMANDS = [
    { command: 'new', description: '创建邮箱' },
    { command: 'address', description: '查看邮箱列表' },
    { command: 'mail', description: '查看邮件' },
    { command: 'bind', description: '绑定已有邮箱' },
    { command: 'unbind', description: '解除绑定，保留邮箱' },
    { command: 'clean', description: '仅清理失效绑定' },
    { command: 'help', description: '查看使用帮助' },
    { command: 'delete', description: '永久删除邮箱及邮件，需二次确认' },
];

export function newTelegramBot(c: Context<HonoCustomType>, token: string): Telegraf {
    const bot = new Telegraf(token);
    const botInfo = getJsonObjectValue<UserFromGetMe>(c.env.TG_BOT_INFO);
    if (botInfo) {
        bot.botInfo = botInfo;
    }

    bot.use(async (ctx, next) => {
        // check if in private chat
        if (ctx.chat?.type !== "private") {
            return;
        }

        const userId = ctx?.message?.from?.id || ctx.callbackQuery?.message?.chat?.id;
        if (!userId) {
            return await ctx.reply("无法获取用户信息");
        }

        const settings = await c.env.KV.get<TelegramSettings>(CONSTANTS.TG_KV_SETTINGS_KEY, "json");
        if (settings?.enableAllowList && settings?.enableAllowList
            && !settings.allowList.includes(userId.toString())
        ) {
            return await ctx.reply("您没有权限使用此机器人");
        }
        try {
            await next();
        } catch (error) {
            console.error("Telegram command failed");
            return await ctx.reply("暂时无法完成操作，请稍后重试。");
        }
    })

    bot.command(['start', 'help'], async ctx => {
        const domains = getDomains(c);
        const prefix = getStringValue(c.env.PREFIX);
        const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const example = domains.length ? 'hello@' + escape(domains[0]) : '';
        const line = ({command, description}: typeof COMMANDS[number]) => '/' + command + '　' + description;
        const text = [
            '📬 <b>临时邮箱助手</b>',
            ...(domains.length ? ['支持域名：' + domains.map(escape).join(' · ')] : []),
            ...(prefix ? ['邮箱前缀：' + escape(prefix)] : []),
            '', '📨 <b>邮箱管理</b>', ...COMMANDS.slice(0,5).map(line),
            '', '🛠 <b>辅助功能</b>', ...COMMANDS.slice(5,7).map(line),
            '', '⚠️ <b>危险操作</b>', line(COMMANDS[7]),
            ...(example ? ['', '💡 <b>使用示例</b>', '<code>/new ' + example + '</code>',
                '<code>/mail ' + escape(prefix || '') + example + '</code>'] : [])
        ].join('\n');
        return ctx.reply(text, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([[
                Markup.button.callback('📨 查看邮件', 'quick:mail'),
                Markup.button.callback('📋 邮箱列表', 'quick:address')
            ]])
        });
    });

    bot.command("new", async (ctx: TgContext) => {
        const userId = ctx?.message?.from?.id;
        if (!userId) {
            return await ctx.reply("无法获取用户信息");
        }
        try {
            // @ts-ignore
            const address = ctx?.message?.text.slice("/new".length).trim();
            const res = await tgUserNewAddress(c, userId.toString(), address);
            return await ctx.reply(`创建地址成功:\n`
                + `地址: ${res.address}\n`
                + `凭证: \`${res.jwt}\`\n`,
                {
                    parse_mode: "Markdown"
                }
            );
        } catch (e) {
            return await ctx.reply(`创建地址失败: ${(e as Error).message}`);
        }
    });

    bot.command("bind", async (ctx: TgContext) => {
        const userId = ctx?.message?.from?.id;
        if (!userId) {
            return await ctx.reply("无法获取用户信息");
        }
        try {
            // @ts-ignore
            const jwt = ctx?.message?.text.slice("/bind".length).trim();
            if (!jwt) {
                return await ctx.reply("请输入凭证");
            }
            const address = await bindTelegramAddress(c, userId.toString(), jwt);
            return await ctx.reply(`绑定成功:\n`
                + `地址: ${address}`
            );
        }
        catch (e) {
            return await ctx.reply(`绑定失败: ${(e as Error).message}`);
        }
    });

    bot.command("unbind", async (ctx: TgContext) => {
        const userId = ctx?.message?.from?.id;
        if (!userId) {
            return await ctx.reply("无法获取用户信息");
        }
        try {
            // @ts-ignore
            const address = ctx?.message?.text.slice("/unbind".length).trim();
            if (!address) {
                return await ctx.reply("请输入地址");
            }
            await unbindTelegramAddress(c, userId.toString(), address);
            return await ctx.reply(`解绑成功:\n地址: ${address}`
            );
        }
        catch (e) {
            return await ctx.reply(`解绑失败: ${(e as Error).message}`);
        }
    })

    // Only a verified, definitively absent identity is safe to prune.
    // An interrupted primary lookup must abort the entire cleanup before KV.put.
    const inspect = async (uid: string) => {
        const key = `${CONSTANTS.TG_KV_PREFIX}:${uid}`;
        const list = await c.env.KV.get<string[]>(key, 'json') || [];
        const active = new Map<string, string>();
        const keep: string[] = [];
        let uncertain = 0;
        for (const token of list) {
            let payload;
            try {
                payload = await Jwt.verify(token, c.env.JWT_SECRET, 'HS256');
            } catch {
                keep.push(token);
                uncertain++;
                continue;
            }
            const id = String(payload.address_id ?? '');
            if (typeof payload.address !== 'string' || !payload.address || !/^[1-9]\d*$/.test(id)) {
                keep.push(token);
                uncertain++;
                continue;
            }
            if (await mailSecurityAddressIdentity(c.env, payload)) {
                keep.push(token);
                active.set(payload.address, id);
            }
        }
        return { key, list, keep, active, uncertain };
    };
    const showAddresses = async (ctx: TgContext, clean: boolean) => {
        if (!ctx.from) return;
        try {
            const { key, list, keep, active, uncertain } = await inspect(String(ctx.from.id));
            const stale = list.length - keep.length;
            if (clean && stale) {
                const latest = await c.env.KV.get<string[]>(key, 'json');
                if (JSON.stringify(latest) !== JSON.stringify(list)) return ctx.reply('绑定已变化，请重新执行 /clean。');
                await c.env.KV.put(key, JSON.stringify(keep));
            }
            const lines = [...active.keys()];
            if (clean) lines.unshift(`已清理 ${stale} 项失效绑定，未删除邮箱。`);
            else if (stale) lines.push(`失效绑定 ${stale} 项，可用 /clean 清理。`);
            if (uncertain) lines.push(`${uncertain} 项暂时无法验证，已保留。`);
            return ctx.reply(lines.join('\n') || '还没有绑定邮箱。可用 /new 创建或 /bind 绑定。');
        } catch {
            return ctx.reply('暂时无法完成绑定检查，请稍后用 /address 核对。');
        }
    };
    bot.command(['address', 'clean', 'cleaninvalidadress'], ctx => showAddresses(ctx, ctx.command !== 'address'));

    const warn = (address: string) => `确认删除邮箱？\n${address}\n邮箱及邮件将永久删除。请在 2 分钟内确认。仅取消推送请用 /unbind。`;
    bot.command('delete', async ctx => {
        if (!getBooleanValue(c.env.ENABLE_USER_DELETE_EMAIL)) return ctx.reply('邮箱删除已关闭。');
        const address = ctx.payload.trim().toLowerCase();
        if (!address) return ctx.reply('请使用 /delete 邮箱地址');
        const id = (await inspect(String(ctx.from.id))).active.get(address);
        if (!id) return ctx.reply('未找到有效绑定，请用 /address 核对。');
        return ctx.reply(warn(address), Markup.inlineKeyboard([
            Markup.button.callback('取消', 'cancel'),
            Markup.button.callback('确认删除', 'del:' + id)
        ]));
    });

    const queryMail = async (ctx: TgContext, address: string, page: number, edit: boolean, pinnedId?: string) => {
        const { active } = await inspect(String(ctx.from!.id));
        if (pinnedId) {
            address = [...active].find(([, id]) => id === pinnedId)?.[0] || '';
            if (!address) return ctx.answerCbQuery('绑定已失效，请重新使用 /mail。');
        }
        if (!address && !edit) address = [...active.keys()][0] || '';
        const id = active.get(address);
        if (!id) return ctx.reply('未找到有效绑定，请用 /address 核对，或用 /bind 绑定邮箱。');
        const row = await c.env.DB.withSession('first-primary').prepare(
            'SELECT raw, id, created_at FROM raw_mails WHERE address = ? AND EXISTS (SELECT 1 FROM address WHERE id = ? AND name = ?) ORDER BY id DESC LIMIT 1 OFFSET ?'
        ).bind(address, id, address, page).first<{raw:string,id:number,created_at:string}>();
        const text = row?.raw ? (await parseMail({ rawEmail: row.raw }, address, row.created_at)).mail : '已经没有邮件了';
        const buttons = [];
        if (page > 0) buttons.push(Markup.button.callback('上一条', `m:${id}:${page-1}`));
        const settings = await c.env.KV.get<TelegramSettings>(CONSTANTS.TG_KV_SETTINGS_KEY, 'json');
        if (settings?.miniAppUrl && row?.id) {
            const url = new URL(settings.miniAppUrl);
            url.pathname = '/telegram_mail';
            url.searchParams.set('mail_id', String(row.id));
            buttons.push(Markup.button.webApp('查看邮件', url.toString()));
        }
        if (row?.raw) buttons.push(Markup.button.callback('下一条', `m:${id}:${page+1}`));
        const keyboard = Markup.inlineKeyboard(buttons);
        if (!edit) return ctx.reply(text || '无邮件', keyboard);
        await ctx.editMessageText(text || '无邮件', keyboard);
        return ctx.answerCbQuery();
    };
    bot.command(['mail', 'mails'], ctx => queryMail(ctx, ctx.payload.trim().toLowerCase(), 0, false));
    bot.on(callbackQuery('data'), async ctx => {
        const { data, message } = ctx.callbackQuery;
        if (!message || !('from' in message) || ctx.from.id !== message.chat.id || message.from?.id !== ctx.botInfo.id)
            return ctx.answerCbQuery('请在原私聊中操作。');
        try {
            if (data === 'quick:mail' || data === 'quick:address') {
                await ctx.answerCbQuery().catch(() => false);
                try {
                    if (data === 'quick:address') return await showAddresses(ctx, false);
                    return await queryMail(ctx, '', 0, false);
                } catch {
                    return ctx.reply('暂时无法读取，请稍后重试。');
                }
            }
            const confirmed = /^del:([1-9]\d*)$/.exec(data);
            if (confirmed || data === 'cancel') {
                if (!('text' in message) || !message.text || message.text !== warn(message.text.split('\n')[1]))
                    return ctx.answerCbQuery('该操作已结束。');
                const address = message.text.split('\n')[1];
                const age = Math.floor(Date.now()/1000) - message.date;
                // Require Telegram's acknowledgement. Cancel and confirm consume the same prompt.
                ctx.telegram.webhookReply = false;
                if (!await ctx.deleteMessage(message.message_id)) return ctx.answerCbQuery('该操作已结束。');
                let result = '已取消，邮箱未删除。';
                if (confirmed && (age < 0 || age >= 120)) result = '确认已过期，请重新使用 /delete。';
                else if (confirmed) {
                    const id = confirmed[1];
                    const { active } = await inspect(String(ctx.from.id));
                    if (!getBooleanValue(c.env.ENABLE_USER_DELETE_EMAIL) || active.get(address) !== id)
                        return ctx.answerCbQuery('绑定已变更或删除已关闭，请重新检查。');
                    const db = c.env.DB.withSession('first-primary');
                    const guard = 'SELECT name FROM address WHERE id = ? AND name = ?';
                    const ops = ['raw_mails','address_sender'].map(table =>
                        db.prepare(`DELETE FROM ${table} WHERE address IN (${guard})`).bind(id,address));
                    ops.push(db.prepare(`DELETE FROM users_address WHERE address_id = ? AND EXISTS (${guard})`).bind(id,id,address));
                    ops.push(db.prepare('DELETE FROM address WHERE id = ? AND name = ?').bind(id,address));
                    const rows = await db.batch(ops);
                    if (rows.length !== 4 || !rows.every(r => r.success) || rows[3].meta.changes !== 1)
                        return ctx.reply('未确认删除结果，请用 /address 核对。');
                    result = `已删除邮箱及邮件：${address}`;
                    try { await pruneDeletedTelegramCredential(c, address, id); }
                    catch { result += '\n绑定清理未完成，请稍后使用 /clean。'; }
                }
                await ctx.reply(result);
                return ctx.answerCbQuery();
            }
            const match = /^m:([1-9]\d*):(\d{1,9})$/.exec(data);
            if (match) return await queryMail(ctx, '', Number(match[2]), true, match[1]);
            const legacy = /^mail_(.+)_(\d{1,9})$/.exec(data);
            if (legacy) return await queryMail(ctx, legacy[1].toLowerCase(), Number(legacy[2]), true);
            return ctx.answerCbQuery('按钮已失效，请重新使用 /mail。');
        } catch {
            return ctx.answerCbQuery('操作未确认，请用 /address 核对或稍后重试。').catch(() => false);
        }
    });
    return bot;
}


export async function initTelegramBotCommands(bot: Telegraf) {
    await bot.telegram.setMyCommands(COMMANDS);
}

const parseMail = async (
    parsedEmailContext: ParsedEmailContext,
    address: string, created_at: string | undefined | null
) => {
    if (!parsedEmailContext.rawEmail) {
        return {};
    }
    try {
        const parsedEmail = await commonParseMail(parsedEmailContext);
        let parsedText = parsedEmail?.text || "";
        if (parsedText.length && parsedText.length > 1000) {
            parsedText = parsedEmail?.text.substring(0, 1000) + "\n\n...\n消息过长请到miniapp查看";
        }
        return {
            isHtml: false,
            mail: `From: ${parsedEmail?.sender || "无发件人"}\n`
                + `To: ${address}\n`
                + (created_at ? `Date: ${created_at}\n` : "")
                + `Subject: ${parsedEmail?.subject}\n`
                + `Content:\n${parsedText || "解析失败，请打开 mini app 查看"}`
        };
    } catch (e) {
        return {
            isHtml: false,
            mail: `解析邮件失败: ${(e as Error).message}`
        };
    }
}


export async function sendMailToTelegram(
    c: Context<HonoCustomType>, address: string,
    parsedEmailContext: ParsedEmailContext,
    storedMailId: number | undefined
) {
    if (!Number.isSafeInteger(storedMailId) || !storedMailId || storedMailId < 1) return;
    if (!c.env.TELEGRAM_BOT_TOKEN || !c.env.KV) {
        return;
    }
    const userId = await c.env.KV.get(`${CONSTANTS.TG_KV_PREFIX}:${address}`);
    const { mail } = await parseMail(parsedEmailContext, address, new Date().toUTCString());
    if (!mail) {
        return;
    }
    const settings = await c.env.KV.get<TelegramSettings>(CONSTANTS.TG_KV_SETTINGS_KEY, "json");
    const globalPush = settings?.enableGlobalMailPush && settings?.globalMailPushList;
    if (!userId && !globalPush) {
        return;
    }
    const mailId = String(storedMailId);
    const bot = newTelegramBot(c, c.env.TELEGRAM_BOT_TOKEN);
    const miniAppButtons = []
    if (settings?.miniAppUrl && settings?.miniAppUrl?.length > 0 && mailId) {
        const url = new URL(settings.miniAppUrl);
        url.pathname = "/telegram_mail"
        url.searchParams.set("mail_id", mailId);
        miniAppButtons.push(Markup.button.webApp("查看邮件", url.toString()));
    }
    const sendNotification = async (targetUserId: string) => {
        const options = { ...Markup.inlineKeyboard([...miniAppButtons]) };
        try {
            await bot.telegram.sendMessage(targetUserId, mail, options);
        } catch {
            console.error("Failed to send Telegram mail notification");
        }
    };
    if (globalPush) {
        for (const pushId of settings.globalMailPushList) {
            await sendNotification(pushId);
        }
    }
    if (!userId) {
        return;
    }
    // A routing hint alone never authorizes disclosure. Failure stays closed
    // for personal delivery; global administrator delivery above is unchanged.
    if (!await telegramOwnsCurrentAddress(c, userId, address)) return;
    await sendNotification(userId);
}

