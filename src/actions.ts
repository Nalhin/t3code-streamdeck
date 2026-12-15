import { action, SingletonAction } from "@elgato/streamdeck";

const pluginUuid = "io.github.nalhin.t3code-streamdeck";

export const threadKeyUuid = `${pluginUuid}.thread`;
export const summaryDialUuid = `${pluginUuid}.summary`;
export const inboxDialUuid = `${pluginUuid}.inbox`;
export const claudeUsageDialUuid = `${pluginUuid}.claude-usage`;
export const codexUsageDialUuid = `${pluginUuid}.codex-usage`;
export const doneDialUuid = `${pluginUuid}.done`;

@action({ UUID: threadKeyUuid })
export class ThreadKey extends SingletonAction {}

@action({ UUID: summaryDialUuid })
export class SummaryDial extends SingletonAction {}

@action({ UUID: inboxDialUuid })
export class InboxDial extends SingletonAction {}

@action({ UUID: doneDialUuid })
export class DoneDial extends SingletonAction {}

@action({ UUID: claudeUsageDialUuid })
export class ClaudeUsageDial extends SingletonAction {}

@action({ UUID: codexUsageDialUuid })
export class CodexUsageDial extends SingletonAction {}
