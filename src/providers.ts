import { claudeMark, openaiMark, type LogoMark } from "./logos";

export type Provider = "claude" | "codex";

export const providerLogos: Record<Provider, LogoMark> = {
	claude: claudeMark,
	codex: openaiMark,
};

export const providerColors: Record<Provider, string> = {
	claude: "#d97757",
	codex: "#ffffff",
};

export const providerNames: Record<Provider, string> = {
	claude: "Claude",
	codex: "Codex",
};

function titleCase(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1);
}

export function toProvider(instanceId: string | null, model: string | null): Provider | null {
	const hint = `${instanceId ?? ""} ${model ?? ""}`.toLowerCase();
	if (hint.includes("claude")) return "claude";
	return hint.includes("codex") || /\b(gpt-|o\d)/.test(hint) ? "codex" : null;
}

export function modelLabel(model: string): string {
	const base = model.replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");
	const claude = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(base);
	if (claude) return `${titleCase(claude[1])} ${claude[2].replace(/-/g, ".")}`;
	const gpt = /^gpt-([\d.]+)(?:-(.+))?$/.exec(base);
	if (gpt) return [`GPT-${gpt[1]}`, ...(gpt[2]?.split("-").map(titleCase) ?? [])].join(" ");
	return base;
}
