export const trendDayCount = 14;

export function dayStarts(now: number): number[] {
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	return Array.from({ length: trendDayCount + 1 }, (_, index) => {
		const day = new Date(today);
		day.setDate(today.getDate() - (trendDayCount - 1) + index);
		return day.getTime();
	});
}

export function dayIndexOf(starts: number[], timestamp: number): number | null {
	if (!Number.isFinite(timestamp) || timestamp < starts[0] || timestamp >= starts[starts.length - 1]) return null;
	return starts.findLastIndex((start) => timestamp >= start);
}
