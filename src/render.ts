import type { LogoMark } from "./logos";
import { providerColors, providerLogos, providerNames, type Provider } from "./providers";
import { isReadyForReview, type DoneMetric, type DoneStats, type T3Snapshot, type ThreadSnapshot, type ThreadStatus } from "./t3-state";
import type { HistoryMetric } from "./usage-history";
import type { HistoryState, UsageLimit, UsageSeverity, UsageState } from "./usage";

interface Palette {
	background: string;
	foreground: string;
	muted: string;
	accent: string;
}

interface ThreadFace {
	palette: Palette;
	label: string;
	time: string;
	isDotFilled: boolean;
}

const fontFamily = "SF Pro Text, Helvetica Neue, Helvetica, Arial, sans-serif";

const statusLabels: Record<ThreadStatus, string> = {
	"needs-input": "Needs you",
	running: "Running",
	completed: "Done",
	failed: "Failed",
	interrupted: "Stopped",
	new: "New",
};

const statusAccents: Record<ThreadStatus, string> = {
	"needs-input": "#f59e0b",
	running: "#3b82f6",
	completed: "#22c55e",
	failed: "#ef4444",
	interrupted: "#a1a1aa",
	new: "#a1a1aa",
};

const quietPalette = (status: ThreadStatus): Palette => ({
	background: "#0a0a0a",
	foreground: "#d4d4d8",
	muted: "#71717a",
	accent: statusAccents[status],
});

function threadPalette(thread: ThreadSnapshot, tick: number): Palette {
	if (thread.status === "needs-input")
		return { background: tick % 2 === 0 ? "#d97706" : "#92400e", foreground: "#ffffff", muted: "#fde68a", accent: "#ffffff" };
	if (thread.status === "running") return { background: "#1d4ed8", foreground: "#ffffff", muted: "#bfdbfe", accent: "#ffffff" };
	if (thread.status === "new") return quietPalette(thread.status);
	if (thread.status === "completed") return { background: "#15803d", foreground: "#ffffff", muted: "#bbf7d0", accent: "#ffffff" };
	if (thread.status === "failed") return { background: "#b91c1c", foreground: "#ffffff", muted: "#fecaca", accent: "#ffffff" };
	return { background: "#3f3f46", foreground: "#ffffff", muted: "#d4d4d8", accent: "#ffffff" };
}

function escapeXml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function truncate(text: string, maxChars: number): string {
	return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

function chunkWord(word: string, maxChars: number): string[] {
	return word.length <= maxChars ? [word] : [word.slice(0, maxChars), ...chunkWord(word.slice(maxChars), maxChars)];
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
	const words = text.split(/\s+/).filter(Boolean).flatMap((word) => chunkWord(word, maxChars + 1));
	const lines = words.reduce<string[]>((result, word) => {
		const current = result.at(-1);
		if (current !== undefined && current.length + 1 + word.length <= maxChars) return [...result.slice(0, -1), `${current} ${word}`];
		return [...result, word];
	}, []);
	if (lines.length <= maxLines) return lines;
	return [...lines.slice(0, maxLines - 1), truncate(`${lines[maxLines - 1]} ${lines[maxLines]}`, maxChars)];
}

function formatRunning(milliseconds: number): string {
	const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	return hours > 0 ? `${hours}h${String(minutes).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatAgo(milliseconds: number): string {
	const minutes = Math.floor(milliseconds / 60_000);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function timeLabel(thread: ThreadSnapshot, now: number): string {
	if (thread.status === "running" && thread.startedAt !== null) return formatRunning(now - thread.startedAt);
	if (thread.completedAt !== null && thread.status !== "needs-input") return formatAgo(now - thread.completedAt);
	return "";
}

const severityColors: Record<Exclude<UsageSeverity, "normal">, string> = {
	warning: "#f59e0b",
	critical: "#ef4444",
};

function formatDuration(milliseconds: number): string {
	const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60_000));
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) return `${days}d ${hours}h`;
	return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function svgCanvas(width: number, height: number, background: string, body: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${background}"/>${body}</svg>`;
}

function svgKey(background: string, body: string): string {
	return svgCanvas(144, 144, background, body);
}

function svgDial(background: string, body: string): string {
	return svgCanvas(200, 100, background, body);
}

function text(x: number, y: number, content: string, attributes: string): string {
	return `<text x="${x}" y="${y}" font-family="${fontFamily}" ${attributes}>${escapeXml(content)}</text>`;
}

function logo(mark: LogoMark, x: number, y: number, size: number, fill = "#ffffff", opacity = 1): string {
	const paths = mark.paths.map((path) => `<path d="${path}" fill="${fill}" fill-rule="${mark.fillRule}"/>`).join("");
	return `<g transform="translate(${x} ${y}) scale(${size / 24})" opacity="${opacity}">${paths}</g>`;
}

function threadFace(thread: ThreadSnapshot, tick: number, now: number): ThreadFace {
	const isStale = !thread.isOnline && (thread.status === "running" || thread.status === "needs-input");
	return {
		palette: isStale ? quietPalette("interrupted") : threadPalette(thread, tick),
		label: isStale ? "Offline" : statusLabels[thread.status],
		time: isStale ? "" : timeLabel(thread, now),
		isDotFilled: thread.status !== "running" || isStale || tick % 2 === 0,
	};
}

function statusMark(face: ThreadFace, provider: Provider | null, cx: number, cy: number): string {
	if (provider !== null)
		return (
			`<g opacity="${face.isDotFilled ? 1 : 0.35}"><circle cx="${cx}" cy="${cy}" r="11" fill="#000000" fill-opacity="0.4"/>` +
			`${logo(providerLogos[provider], cx - 7, cy - 7, 14, providerColors[provider])}</g>`
		);
	return face.isDotFilled
		? `<circle cx="${cx}" cy="${cy}" r="6" fill="${face.palette.accent}"/>`
		: `<circle cx="${cx}" cy="${cy}" r="5" fill="none" stroke="${face.palette.accent}" stroke-width="2"/>`;
}

const remoteIcon = ["M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"];

function placeLabel(thread: ThreadSnapshot): string {
	return [thread.projectTitle, thread.remoteLabel].filter(Boolean).join(" · ");
}

export function renderThreadKey(thread: ThreadSnapshot | undefined, tick: number, now: number): string {
	if (thread === undefined) return svgKey("#000000", "");
	const face = threadFace(thread, tick, now);
	const { palette } = face;
	const titleLines = wrapText(thread.title, 12, 3).map((line, index) =>
		text(9, 60 + index * 23, line, `font-size="18" font-weight="600" fill="${palette.foreground}"`),
	);
	return svgKey(
		palette.background,
		[
			statusMark(face, thread.provider, 16, 22),
			text(31, 28, face.label, `font-size="17" font-weight="700" fill="${palette.foreground}"`),
			text(136, 28, face.time, `font-size="14" text-anchor="end" fill="${palette.muted}"`),
			...titleLines,
			thread.remoteLabel === null ? "" : strokeIcon(remoteIcon, 120, 121, 16, palette.muted),
			text(9, 134, truncate(thread.projectTitle, thread.remoteLabel === null ? 16 : 13), `font-size="14" fill="${palette.muted}"`),
		].join(""),
	);
}

export function renderQueueDial(thread: ThreadSnapshot, position: number, total: number, tick: number, now: number): string {
	const face = threadFace(thread, tick, now);
	const { palette } = face;
	const titleLines = wrapText(thread.title, 18, 2).map((line, index) =>
		text(10, 49 + index * 21, line, `font-size="17" font-weight="600" fill="${palette.foreground}"`),
	);
	return svgDial(
		palette.background,
		[
			statusMark(face, thread.provider, 16, 17),
			text(32, 23, face.label, `font-size="16" font-weight="700" fill="${palette.foreground}"`),
			text(191, 23, face.time, `font-size="14" text-anchor="end" fill="${palette.muted}"`),
			...titleLines,
			thread.remoteLabel === null ? "" : strokeIcon(remoteIcon, 10, 81, 13, palette.muted),
			text(thread.remoteLabel === null ? 10 : 27, 92, truncate(placeLabel(thread), 18), `font-size="13" fill="${palette.muted}"`),
			text(191, 92, `${position + 1}/${total}`, `font-size="13" text-anchor="end" fill="${palette.muted}"`),
		].join(""),
	);
}

function usageMessage(state: UsageState): string | null {
	if (state.kind === "loading") return "Loading";
	if (state.kind === "error") return state.message;
	return state.limits.length === 0 ? "No limits" : null;
}

function percentLeft(limit: UsageLimit): number {
	return Math.min(100, Math.max(0, Math.round(100 - limit.percent)));
}

function limitColor(provider: Provider, limit: UsageLimit): string {
	return limit.severity === "normal" ? providerColors[provider] : severityColors[limit.severity];
}

function formatMoney(amount: number): string {
	if (amount >= 1000) return `$${(amount / 1000).toFixed(1)}k`;
	if (amount >= 10 || amount === 0) return `$${Math.round(amount)}`;
	return `$${amount.toFixed(2)}`;
}

function formatTokens(count: number): string {
	const units: [number, string][] = [
		[1e9, "B"],
		[1e6, "M"],
		[1e3, "k"],
	];
	const unit = units.find(([size]) => count >= size);
	if (unit === undefined) return String(Math.round(count));
	const scaled = count / unit[0];
	return `${scaled < 10 ? scaled.toFixed(1) : Math.round(scaled)}${unit[1]}`;
}

const historyFormats: Record<HistoryMetric, (value: number) => string> = {
	spending: formatMoney,
	tokens: formatTokens,
};

const historyUnits: Record<HistoryMetric, string> = {
	spending: "today",
	tokens: "tokens",
};

const contentLeft = 46;
const contentWidth = 146;

function pageDots(color: string, page: number, pageCount: number): string {
	if (pageCount < 2) return "";
	return Array.from({ length: pageCount }, (_, index) => {
		const cx = 22 - ((pageCount - 1) * 8) / 2 + index * 8;
		return `<circle cx="${cx}" cy="90" r="2.5" fill="${index === page ? color : "#3f3f46"}"/>`;
	}).join("");
}

function usageFrame(provider: Provider, page: number, pageCount: number, body: string): string {
	const color = providerColors[provider];
	return svgDial("#0a0a0a", logo(providerLogos[provider], 8, 34, 28, color) + pageDots(color, page, pageCount) + body);
}

function messageBody(provider: Provider, message: string): string {
	return (
		text(contentLeft + 4, 46, providerNames[provider], `font-size="18" font-weight="700" fill="#d4d4d8"`) +
		text(contentLeft + 4, 70, message, `font-size="15" fill="#71717a"`)
	);
}

type Pace = "ahead" | "on" | "under";

const paceIcons: Record<Pace, string[]> = {
	ahead: ["M22 7 13.5 15.5 8.5 10.5 2 17", "M16 7h6v6"],
	on: ["m12 14 4-4", "M3.34 19a10 10 0 1 1 17.32 0"],
	under: ["M22 17 13.5 8.5 8.5 13.5 2 7", "M16 17h6v-6"],
};

const resetIcon = ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"];

function strokeIcon(paths: string[], x: number, y: number, size: number, color: string): string {
	const body = paths.map((path) => `<path d="${path}"/>`).join("");
	return `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

function timeLeftPercent(limit: UsageLimit, now: number): number | null {
	if (limit.resetsAt === null || limit.windowMs === null || limit.windowMs <= 0) return null;
	return Math.min(100, Math.max(0, ((limit.resetsAt - now) / limit.windowMs) * 100));
}

function paceOf(limit: UsageLimit, timeLeft: number | null): Pace | null {
	if (timeLeft === null) return null;
	const difference = percentLeft(limit) - timeLeft;
	if (difference < -5) return "ahead";
	return difference > 5 ? "under" : "on";
}

function limitBar(color: string, left: number, timeLeft: number | null, top: number, height: number): string {
	const filled = (contentWidth * left) / 100;
	const hatchId = `hatch-${color.replace("#", "")}`;
	const tickX = timeLeft === null ? null : Math.min(contentLeft + contentWidth - 3, Math.max(contentLeft + 3, contentLeft + (contentWidth * timeLeft) / 100));
	return (
		`<defs><pattern id="${hatchId}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.4" height="4" fill="${color}"/></pattern></defs>` +
		`<clipPath id="bar-${top}"><rect x="${contentLeft}" y="${top}" width="${contentWidth}" height="${height}" rx="3"/></clipPath>` +
		`<g clip-path="url(#bar-${top})">` +
		`<rect x="${contentLeft}" y="${top}" width="${contentWidth}" height="${height}" fill="#27272a"/>` +
		`<rect x="${contentLeft + filled}" y="${top}" width="${contentWidth - filled}" height="${height}" fill="url(#${hatchId})" opacity="0.45"/>` +
		`<rect x="${contentLeft}" y="${top}" width="${filled}" height="${height}" fill="${color}" fill-opacity="0.42"/>` +
		`</g>` +
		(tickX === null
			? ""
			: `<rect x="${tickX - 2.5}" y="${top}" width="5" height="${height}" fill="#0a0a0a"/><rect x="${tickX - 1}" y="${top + 1}" width="2" height="${height - 2}" rx="1" fill="#ffffff"/>`)
	);
}

function limitRow(provider: Provider, limit: UsageLimit, top: number, now: number): string {
	const color = limitColor(provider, limit);
	const left = percentLeft(limit);
	const timeLeft = timeLeftPercent(limit, now);
	const pace = paceOf(limit, timeLeft);
	const right = contentLeft + contentWidth;
	const percentRight = pace === null ? right : right - 15;
	return (
		text(contentLeft, top + 14, truncate(limit.label, 6), `font-size="14" font-weight="700" fill="#d4d4d8"`) +
		text(percentRight, top + 14, "left", `font-size="11" text-anchor="end" fill="#a1a1aa"`) +
		text(percentRight - 23, top + 14, `${left}%`, `font-size="16" font-weight="700" text-anchor="end" fill="${limit.severity === "normal" ? "#ffffff" : color}"`) +
		(pace === null ? "" : strokeIcon(paceIcons[pace], right - 12, top + 3, 12, pace === "ahead" ? "#f59e0b" : "#a1a1aa")) +
		limitBar(color, left, timeLeft, top + 20, 11) +
		(limit.resetsAt === null
			? ""
			: strokeIcon(resetIcon, contentLeft, top + 34, 9, "#a1a1aa") + text(contentLeft + 12, top + 42, formatDuration(limit.resetsAt - now), `font-size="11" fill="#a1a1aa"`))
	);
}

export function renderUsageOptIn(provider: Provider, page: number, pageCount: number): string {
	return usageFrame(provider, page, pageCount, messageBody(provider, "Press to show limits"));
}

export function renderUsageDial(provider: Provider, state: UsageState, now: number, page = 0, pageCount = 1): string {
	const message = usageMessage(state);
	if (message !== null || state.kind !== "ready") return usageFrame(provider, page, pageCount, messageBody(provider, message ?? ""));
	const limits = state.limits.slice(0, 2);
	const rowHeight = 47;
	const firstTop = (100 - limits.length * rowHeight) / 2 + 1;
	const rows = limits.map((limit, index) => limitRow(provider, limit, firstTop + index * rowHeight, now)).join("");
	return usageFrame(provider, page, pageCount, `<g opacity="${state.isStale ? 0.5 : 1}">${rows}</g>`);
}

interface Point {
	x: number;
	y: number;
}

function monotoneTangents(points: Point[]): number[] {
	if (points.length < 2) return [0];
	const slopes = points.slice(1).map((point, index) => {
		const dx = point.x - points[index].x;
		return dx === 0 ? 0 : (point.y - points[index].y) / dx;
	});
	const tangents = points.map((_, index) => {
		if (index === 0) return slopes[0];
		if (index === points.length - 1) return slopes[index - 1];
		const previous = slopes[index - 1];
		const next = slopes[index];
		return previous * next <= 0 ? 0 : (previous + next) / 2;
	});
	slopes.forEach((slope, index) => {
		if (slope === 0) {
			tangents[index] = 0;
			tangents[index + 1] = 0;
			return;
		}
		const a = tangents[index] / slope;
		const b = tangents[index + 1] / slope;
		const magnitude = a * a + b * b;
		if (magnitude <= 9) return;
		const scale = 3 / Math.sqrt(magnitude);
		tangents[index] = scale * a * slope;
		tangents[index + 1] = scale * b * slope;
	});
	return tangents;
}

function smoothPath(points: Point[]): string {
	const tangents = monotoneTangents(points);
	const format = (value: number) => value.toFixed(2);
	return points.reduce((path, point, index) => {
		if (index === 0) return `M${format(point.x)},${format(point.y)}`;
		const from = points[index - 1];
		const dx = point.x - from.x;
		const c1 = `${format(from.x + dx / 3)},${format(from.y + (tangents[index - 1] * dx) / 3)}`;
		const c2 = `${format(point.x - dx / 3)},${format(point.y - (tangents[index] * dx) / 3)}`;
		return `${path} C${c1} ${c2} ${format(point.x)},${format(point.y)}`;
	}, "");
}

function trendChart(values: number[], color: string): string {
	const top = 34;
	const bottom = 86;
	const highest = Math.max(...values, 0);
	const stepX = values.length < 2 ? 0 : contentWidth / (values.length - 1);
	const points = values.map((value, index) => ({
		x: contentLeft + index * stepX,
		y: highest === 0 ? bottom : bottom - (value / highest) * (bottom - top),
	}));
	const line = smoothPath(points);
	const right = contentLeft + contentWidth;
	const grid = [top, (top + bottom) / 2, bottom]
		.map((y) => `<line x1="${contentLeft}" x2="${right}" y1="${y}" y2="${y}" stroke="#27272a" stroke-width="1"/>`)
		.join("");
	return (
		grid +
		`<path d="${line} L${right},${bottom} L${contentLeft},${bottom} Z" fill="${color}" fill-opacity="0.12"/>` +
		`<path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
	);
}

function trendBody(value: string, unit: string, summary: string, values: number[], color: string, isStale: boolean): string {
	return (
		`<text x="${contentLeft}" y="21" font-family="${fontFamily}"><tspan font-size="17" font-weight="700" fill="#ffffff">${escapeXml(value)}</tspan><tspan dx="4" font-size="11" fill="#a1a1aa">${escapeXml(unit)}</tspan></text>` +
		text(contentLeft + contentWidth, 21, summary, `font-size="12" text-anchor="end" fill="#a1a1aa"`) +
		`<g opacity="${isStale ? 0.5 : 1}">${trendChart(values, color)}</g>`
	);
}

export function renderHistoryDial(provider: Provider, metric: HistoryMetric, state: HistoryState, page: number, pageCount: number): string {
	if (state.kind !== "ready") return usageFrame(provider, page, pageCount, messageBody(provider, state.kind === "loading" ? "Loading" : state.message));
	const values = state.days.map((day) => day.value);
	const total = values.reduce((sum, value) => sum + value, 0);
	const format = historyFormats[metric];
	return usageFrame(
		provider,
		page,
		pageCount,
		trendBody(format(values.at(-1) ?? 0), historyUnits[metric], `${format(total)} in ${values.length}d`, values, providerColors[provider], state.isStale),
	);
}

const circle = (cx: number, cy: number, r: number) => `M${cx + r} ${cy}a${r} ${r} 0 1 1-${r * 2} 0a${r} ${r} 0 1 1 ${r * 2} 0`;

export const doneMetrics: DoneMetric[] = ["tasks", "merged", "turns"];

const doneStyles: Record<DoneMetric, { icon: string[]; color: string; unit: string }> = {
	tasks: { icon: [circle(12, 12, 10), "m9 12 2 2 4-4"], color: "#22c55e", unit: "done" },
	merged: { icon: [circle(18, 18, 3), circle(6, 6, 3), "M6 21V9a9 9 0 0 0 9 9"], color: "#a371f7", unit: "merged" },
	turns: { icon: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"], color: "#3b82f6", unit: "turns" },
};

export function renderDoneDial(stats: DoneStats | null, page: number): string {
	const metric = doneMetrics[page] ?? "tasks";
	const style = doneStyles[metric];
	const frame = strokeIcon(style.icon, 9, 34, 28, style.color) + pageDots(style.color, page, doneMetrics.length);
	if (stats === null)
		return svgDial(
			"#0a0a0a",
			frame +
				text(contentLeft + 4, 46, "T3 Code", `font-size="18" font-weight="700" fill="#d4d4d8"`) +
				text(contentLeft + 4, 70, "No data", `font-size="15" fill="#71717a"`),
		);
	const values = stats[metric];
	const total = values.reduce((sum, value) => sum + value, 0);
	return svgDial("#0a0a0a", frame + trendBody(String(values.at(-1) ?? 0), `${style.unit} today`, `${total} in ${values.length}d`, values, style.color, false));
}

interface SummaryRow {
	count: number;
	label: string;
	color: string;
}

interface Summary {
	rows: SummaryRow[];
	isAlerting: boolean;
	foreground: string;
	background: string;
}

function summarize(snapshot: T3Snapshot, tick: number): Summary {
	const countOf = (predicate: (thread: ThreadSnapshot) => boolean) => snapshot.threads.filter(predicate).length;
	const needsInput = countOf((thread) => thread.isOnline && thread.status === "needs-input");
	const isAlerting = needsInput > 0 && tick % 2 === 0;
	return {
		rows: [
			{ count: countOf((thread) => thread.isOnline && thread.status === "running"), label: "running", color: "#3b82f6" },
			{ count: needsInput, label: "need you", color: isAlerting ? "#ffffff" : "#f59e0b" },
			{ count: countOf(isReadyForReview), label: "to review", color: "#22c55e" },
		],
		isAlerting,
		foreground: isAlerting ? "#ffffff" : "#e4e4e7",
		background: isAlerting ? "#d97706" : "#0a0a0a",
	};
}

function summaryTextColor(summary: Summary, count: number): string {
	return count > 0 ? summary.foreground : summary.isAlerting ? "#fde68a" : "#71717a";
}

export function renderSummaryDial(snapshot: T3Snapshot | null, tick: number): string {
	if (snapshot === null || !snapshot.isOnline)
		return svgDial(
			"#0a0a0a",
			text(100, 46, "T3 Code", `font-size="20" font-weight="700" text-anchor="middle" fill="#d4d4d8"`) +
				text(100, 72, snapshot === null ? "No data" : "Offline", `font-size="15" text-anchor="middle" fill="#71717a"`),
		);
	const summary = summarize(snapshot, tick);
	const body = summary.rows
		.map(({ count, label, color }, index) => {
			const center = 34 + index * 66;
			return (
				`<circle cx="${center}" cy="20" r="6" fill="${color}"/>` +
				text(center, 60, String(count), `font-size="32" font-weight="700" text-anchor="middle" fill="${summaryTextColor(summary, count)}"`) +
				text(center, 86, label, `font-size="13" text-anchor="middle" fill="${summaryTextColor(summary, count)}"`)
			);
		})
		.join("");
	return svgDial(summary.background, body);
}

export function toDataUrl(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function toBase64DataUrl(svg: string): string {
	return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
