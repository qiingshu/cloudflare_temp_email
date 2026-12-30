import { CONSTANTS } from "../constants";

export const isBlocked = async (from: string, env: Bindings): Promise<boolean> => {
    const sender = String(from).toLowerCase();
    const matches = (rule: unknown): boolean => {
        if (typeof rule !== "string") return false;
        const word = rule.trim().toLowerCase();
        return word.length > 0 && sender.includes(word);
    };

    if (typeof env.BLACK_LIST === "string" && env.BLACK_LIST.split(",").some(matches)) {
        return true;
    }
    if (!env.KV) {
        return false;
    }
    const blockList = await env.KV.get<string[]>(CONSTANTS.EMAIL_KV_BLACK_LIST, 'json') || [];
    return blockList.some(matches);
}
