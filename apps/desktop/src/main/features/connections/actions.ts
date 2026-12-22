import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { randomUUID } from 'node:crypto';
import type {
  ConnectionAction,
  DraftReview,
  TeamEffectScope,
  ZendeskDecision,
} from '../../../contracts/connections';
import { RejectedConnectionAction } from '../../integrations/connection-oauth.ts';

export function actionReceipt(action: ConnectionAction) {
  return {
    id: action.id,
    operation: action.tool,
    status: action.status,
    ...(action.zendeskReview ? { review: action.zendeskReview } : {}),
    message:
      action.status === 'cancelled'
        ? 'Cancelled before execution.'
        : action.message,
  };
}

/**
 * Hears every write a person approved that its provider then verified, so the
 * chat can carry on from the result. Set once by the chat IPC.
 */
export const verifiedWrites: {
  listener?: (
    chatId: string,
    receipt: ReturnType<typeof actionReceipt>,
  ) => void;
} = {};

// Composed in Electron main. Only an explicit approved action can reserve an effect.
export const teamCaseEffects: {
  capture?: (chatId: string, caseId?: string) => TeamEffectScope | undefined;
  begin?: (
    scope: TeamEffectScope,
    id: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  finish?: (scope: TeamEffectScope, id: string) => Promise<void>;
} = {};

const resultReceipts = new WeakMap<
  CallToolResult,
  ReturnType<typeof actionReceipt>
>();
export const receiptForResult = (result: CallToolResult) =>
  resultReceipts.get(result);

export class ConnectionActionError extends Error {
  readonly receipt: ReturnType<typeof actionReceipt>;
  constructor(error: unknown, receipt: ReturnType<typeof actionReceipt>) {
    super(error instanceof Error ? error.message : 'Connector action failed.');
    this.receipt = receipt;
  }
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );

// Money-moving tools always wait for an in-chat approval, even when a custom
// connection marks them read only. Plain reads (get_charge, list_refunds) still run.
// ponytail: name heuristic; move to a per-tool `sensitive` flag if tools get vaguer names.
const READ_VERB =
  /^(get|list|search|read|retrieve|fetch|find|lookup|query|describe|view|show)(_|-|[A-Z]|$)/i;
const MONEY =
  /refund|payout|transfer|charge|payment|pay_|invoice|subscription|balance|credit|coupon|discount|dispute/i;
export const requiresApproval = (tool: Tool) =>
  tool.annotations?.readOnlyHint !== true ||
  (MONEY.test(tool.name) && !READ_VERB.test(tool.name));

// Chats an Autopilot controls: no tool that needs approval runs there.
// ponytail: a module set for the 3 construction sites (zendesk, linear,
// connections); move it to a constructor option if a 4th appears.
export const readOnlyChats = new Set<string>();

// A model's tool call can end before a person decides: its turn ends, Codex
// code mode yields, a tool timeout fires. Approvals it opens must outlive it,
// so a call marked here gets "waiting on the card" back at once instead.
const modelCalls = new WeakSet<AbortSignal>();
export const modelCall = (signal: AbortSignal) => {
  modelCalls.add(signal);
  return signal;
};

export class ConnectionActions {
  private label: string | (() => string);
  private get name() {
    return typeof this.label === 'function' ? this.label() : this.label;
  }
  private receipts: () => ConnectionAction[];
  private save: () => Promise<void>;
  private changed: () => void;
  private returnedMessage?: string;
  private context: () => {
    account?: string;
    scope?: string;
    principal?: string;
  };
  private pending = new Map<string, (approved: boolean) => void>();
  private calls = new Map<AbortController, string>();
  // Approvals a model opened: they stay until the person decides.
  private kept = new Set<AbortController>();
  private cancelled = new Set<string>();
  private validator = new AjvJsonSchemaValidator();
  constructor(
    name: string | (() => string),
    receipts: () => ConnectionAction[],
    save: () => Promise<void>,
    changed: () => void,
    context: () => {
      account?: string;
      scope?: string;
      principal?: string;
    } = () => ({}),
    returnedMessage?: string,
  ) {
    this.label = name;
    this.receipts = receipts;
    this.save = save;
    this.changed = changed;
    this.context = context;
    this.returnedMessage = returnedMessage;
  }
  recover() {
    for (const action of this.receipts()) {
      if (action.status === 'running') {
        action.status = 'unknown';
        action.message = `Supahelp closed before the result was recorded. Check ${this.name} before retrying.`;
      }
      if (action.status === 'pending') action.status = 'cancelled';
    }
  }
  resumeChat(id: string) {
    this.cancelled.delete(id);
  }
  isCancelled(id: string) {
    return this.cancelled.has(id);
  }
  cancelChat(id: string) {
    this.cancelled.add(id);
    for (const [controller, chatId] of this.calls)
      if (id === chatId && !this.kept.has(controller)) controller.abort();
  }
  cancelAll() {
    for (const controller of this.calls.keys()) controller.abort();
  }
  async cancelCase(caseId: string) {
    let changed = false;
    for (const action of this.receipts())
      if (
        (action.source?.caseId === caseId ||
          action.teamEffect?.caseId === caseId) &&
        action.status === 'pending'
      ) {
        action.status = 'cancelled';
        action.message =
          'Case authority changed. Review the case before proposing another action.';
        this.pending.get(action.id)?.(false);
        changed = true;
      }
    if (changed) {
      await this.save();
      this.changed();
    }
  }
  async decide(id: string, decision: ZendeskDecision) {
    const action = this.receipts().find((item) => item.id === id);
    if (
      action &&
      (action.principal ?? null) !== (this.context().principal ?? null)
    )
      throw Error('Return to the account that owns this action.');
    if (decision === 'reply-found' || decision === 'reply-not-found') {
      if (
        this.name !== 'Zendesk' ||
        (action?.status !== 'unknown' && action?.status !== 'reviewed') ||
        action.tool !== 'reply_to_ticket' ||
        action.zendeskReview ||
        action.scope !== this.context().scope
      )
        throw Error('This reply is no longer awaiting verification.');
      if (action.teamEffect)
        await teamCaseEffects.finish?.(action.teamEffect, action.id);
      action.status = 'reviewed';
      action.zendeskReview = decision;
      action.message =
        decision === 'reply-found'
          ? 'You confirmed the reply is on the Zendesk ticket.'
          : 'You confirmed the reply was not posted in Zendesk.';
      await this.save();
      this.changed();
      return;
    }
    if (decision === 'checked' && action?.status === 'unknown') {
      if (action.teamEffect)
        await teamCaseEffects.finish?.(action.teamEffect, action.id);
      action.status = 'reviewed';
      action.message = `You confirmed you checked the outcome in ${this.name}.`;
      await this.save();
      this.changed();
      return;
    }
    const resolve = this.pending.get(id);
    if (!action || action.status !== 'pending' || !resolve)
      throw Error('This action is no longer pending.');
    // The turn that asked may be over; the person approving resumes the chat.
    if (decision === 'approve') this.cancelled.delete(action.chatId);
    resolve(decision === 'approve');
  }
  async run(
    chatId: string,
    tool: Tool,
    supplied: Record<string, unknown>,
    active: () => void,
    execute: (
      args: Record<string, unknown>,
      signal: AbortSignal,
    ) => Promise<CallToolResult>,
    signal?: AbortSignal,
    verify?: (
      result: CallToolResult,
      args: Record<string, unknown>,
      signal: AbortSignal,
    ) => Promise<string | undefined>,
    effect = (args: Record<string, unknown>) => args,
    source?: { caseId: string; resolutionId: string },
    pending?: (id: string) => void,
    replyIndex?: number,
    draftReview?: DraftReview,
  ) {
    signal?.throwIfAborted();
    // A result, not a throw: connectorAgent replaces thrown errors with
    // generic text, and the model needs this one.
    if (readOnlyChats.has(chatId) && requiresApproval(tool))
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: 'Autopilot can only read. Note this for the person in the hand-off.',
          },
        ],
      };
    active();
    const args = structuredClone(supplied);
    if (
      JSON.stringify(args).length > 48000 ||
      !this.validator.getValidator(tool.inputSchema)(args).valid
    )
      throw Error(`Invalid ${this.name} tool inputs.`);
    const controller = new AbortController();
    this.calls.set(controller, chatId);
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    let action: ConnectionAction | undefined;
    let approval: Promise<boolean> | undefined;
    const cleanup = () => {
      controller.abort();
      if (action) this.pending.delete(action.id);
      this.calls.delete(controller);
      this.kept.delete(controller);
      signal?.removeEventListener('abort', abort);
    };
    const fail = async (error: unknown): Promise<never> => {
      if (action) {
        action.status =
          action.status === 'running'
            ? error instanceof RejectedConnectionAction
              ? 'failed'
              : 'unknown'
            : action.status === 'pending'
              ? 'cancelled'
              : action.status;
        if (action.status === 'unknown')
          action.message = `The result is uncertain. Check ${this.name} before retrying; Supahelp will not automatically repeat this action.`;
        if (
          error instanceof RejectedConnectionAction &&
          action.status === 'failed'
        )
          action.message = error.message;
        await this.save();
        this.changed();
        throw new ConnectionActionError(error, actionReceipt(action));
      }
      throw error;
    };
    let reserved = false;
    let preparing = false;
    let startedProvider = false;
    const settle = async () => {
      if (action?.teamEffect)
        await teamCaseEffects.finish?.(action.teamEffect, action.id);
    };
    const finish = async () => {
      try {
        if (approval) {
          const approved = await approval;
          active();
          if (!approved || controller.signal.aborted)
            throw Error(`${this.name} action cancelled.`);
          action!.status = 'running';
          await this.save();
          this.changed();
          if (action?.teamEffect && teamCaseEffects.begin) {
            preparing = true;
            reserved = await teamCaseEffects.begin(
              action.teamEffect,
              action.id,
              controller.signal,
            );
            preparing = false;
          }
        }
        active();
        controller.signal.throwIfAborted();
        startedProvider = true;
        const result = await execute(args, controller.signal);
        if (action) {
          action.status = result.isError ? 'unknown' : 'returned';
          action.message = result.isError
            ? `${this.name} reported an error. Check whether the change took effect before trying again.`
            : (this.returnedMessage ??
              `Supahelp can’t independently confirm this result. Check ${this.name} to be sure.`);
          if (
            this.name === 'Zendesk' &&
            typeof result._meta?.zendeskAuditId === 'number'
          )
            action.zendeskAuditId = result._meta.zendeskAuditId;
          if (!result.isError && verify) {
            action.status = 'unknown';
            if (action.zendeskAuditId) await this.save();
            try {
              active();
              const confirmation = await verify(
                result,
                args,
                controller.signal,
              );
              if (confirmation) {
                action.status = 'verified';
                action.message = confirmation;
              } else
                action.message = `${this.name} returned a result, but the requested fields could not all be verified. Check ${this.name} before repeating the change.`;
            } catch {
              action.message = `${this.name} returned a result, but the follow-up check did not finish. Check ${this.name} before repeating the action.`;
            }
          }
          if (reserved && action.status !== 'unknown') {
            try {
              await settle();
            } catch {
              action.status = 'unknown';
              action.message =
                'The provider returned a result, but Supahelp could not close its receipt. Check the outcome before continuing.';
            }
          }
          await this.save();
          this.changed();
          // A resolved case's closing note is not a step to carry on from.
          if (action.status === 'verified' && !source)
            verifiedWrites.listener?.(chatId, actionReceipt(action));
        }
        if (action) resultReceipts.set(result, actionReceipt(action));
        return result;
      } catch (error) {
        if (
          action &&
          (!startedProvider ||
            (reserved && error instanceof RejectedConnectionAction))
        ) {
          try {
            if (preparing || reserved) await settle();
            if (!startedProvider && action.status === 'running')
              action.status = 'cancelled';
          } catch {
            action.status = 'unknown';
            action.message =
              'The shared action receipt is still open. Check the outcome before continuing.';
          }
        }
        return await fail(error);
      } finally {
        cleanup();
      }
    };
    try {
      if (requiresApproval(tool)) {
        const context = this.context();
        if (this.name === 'Zendesk' && tool.name === 'reply_to_ticket') {
          const previous = this.receipts().find(
            (item) =>
              item.tool === tool.name &&
              item.chatId === chatId &&
              (item.principal ?? null) === (context.principal ?? null) &&
              (!item.scope || item.scope === context.scope) &&
              item.arguments.ticket_id === args.ticket_id &&
              (item.status === 'unknown' ||
                (item.status === 'reviewed' &&
                  item.zendeskReview !== 'reply-not-found' &&
                  (!item.zendeskReview || item.arguments.body === args.body)) ||
                (item.status === 'verified' &&
                  item.arguments.body === args.body)),
          );
          if (previous)
            throw new ConnectionActionError(
              Error(
                previous.status === 'unknown' ||
                  (previous.status === 'reviewed' && !previous.zendeskReview)
                  ? 'This reply has an uncertain outcome. Check its receipt before retrying.'
                  : 'This reply was already verified on the ticket.',
              ),
              actionReceipt(previous),
            );
        }
        if (
          this.receipts().some(
            (item) =>
              (source &&
                item.source?.resolutionId === source.resolutionId &&
                !['failed', 'cancelled', 'reviewed'].includes(item.status)) ||
              (['pending', 'running', 'unknown'].includes(item.status) &&
                item.tool === tool.name &&
                (!item.scope ||
                  !context.scope ||
                  item.scope === context.scope) &&
                (canonical(effect(item.arguments)) ===
                  canonical(effect(args)) ||
                  (source &&
                    item.source?.resolutionId === source.resolutionId))),
          )
        )
          throw Error(
            'This action already exists or has an uncertain outcome. Check its receipt before retrying.',
          );
        const teamEffect = teamCaseEffects.capture?.(chatId, source?.caseId);
        action = {
          id: randomUUID(),
          ...(teamEffect ? { teamEffect } : {}),
          chatId,
          ...(replyIndex === undefined ? {} : { replyIndex }),
          draftReview: draftReview ?? null,
          tool: tool.name,
          ...context,
          arguments: args,
          ...(source ? { source } : {}),
          status: 'pending',
        };
        this.receipts().unshift(action);
        approval = new Promise<boolean>((resolve) => {
          const done = (approved: boolean) => {
            controller.signal.removeEventListener('abort', cancelled);
            this.pending.delete(action!.id);
            resolve(approved);
          };
          const cancelled = () => done(false);
          if (controller.signal.aborted) return resolve(false);
          this.pending.set(action!.id, done);
          controller.signal.addEventListener('abort', cancelled, {
            once: true,
          });
        });
        await this.save();
        this.changed();
        pending?.(action.id);
        if (signal && modelCalls.has(signal)) {
          // The model's call can end before the person decides; the
          // approval stays on its card and finishes on its own.
          signal.removeEventListener('abort', abort);
          this.kept.add(controller);
          void finish().catch(() => {});
          const result: CallToolResult = {
            content: [
              {
                type: 'text',
                text: `Approval requested. Nothing runs until the person approves this exact ${this.name} action on its card in this chat. Tell them it is waiting for their approval there, do not call it again, and end your turn. Its receipt shows the outcome.`,
              },
            ],
          };
          resultReceipts.set(result, actionReceipt(action));
          return result;
        }
      }
    } catch (error) {
      cleanup();
      return await fail(error);
    }
    return finish();
  }
}
