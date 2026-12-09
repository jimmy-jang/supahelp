import type { ReactNode } from 'react';
import type { Conversation, Reply } from '../../../contracts/chat';
import type { ConnectionAction } from '../../../contracts/connections';
import { useConnections } from '../settings/useConnections';
import { useLinear } from '../settings/useLinear';
import { useZendesk } from '../settings/useZendesk';
import { ConnectionReceipts } from './ConnectionReceipts';
import { usesDraft } from './decision-model';

type Decide = (
  id: string,
  decision: 'approve' | 'deny' | 'checked',
) => Promise<Reply<void>>;

// Preserve the saved placement of receipts created before reply anchors.
const KEY = 'supahelp.actionAnchors';
const anchors: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
})();
function anchorOf(id: string, last: number) {
  if (
    (!Number.isInteger(anchors[id]) || anchors[id] < 0 || anchors[id] > last) &&
    last >= 0
  ) {
    anchors[id] = last;
    try {
      localStorage.setItem(KEY, JSON.stringify(anchors));
    } catch {
      // Storage is optional; the card falls back to the end of the chat.
    }
  }
  const anchor = anchors[id];
  return anchor >= 0 && anchor <= last ? anchor : last;
}

export type DraftActions = {
  connector?: ReactNode;
  customer?: ReactNode;
  connectorError?: string;
  customerError?: string;
};

export function useChatActions(
  chatId: string | undefined,
  count: number,
  work?: Pick<Conversation, 'connectorDraft' | 'customerReply' | 'decision'>,
) {
  const linear = useLinear().snapshot;
  const zendesk = useZendesk().snapshot;
  const catalog = useConnections().snapshot;
  const last = count - 1;
  const groups: {
    key: string;
    name: string;
    actions: ConnectionAction[];
    decide: Decide;
  }[] = chatId
    ? [
        {
          key: 'linear',
          name: 'Linear',
          actions: linear?.actions ?? [],
          decide: (id, d) => window.supahelp.decideLinearAction(id, d),
        },
        {
          key: 'zendesk',
          name: 'Zendesk',
          actions: zendesk?.actions ?? [],
          decide: (id, d) => window.supahelp.decideZendeskAction(id, d),
        },
        ...(catalog?.connections ?? []).map((c) => ({
          key: c.id,
          name: c.name,
          actions: c.actions,
          decide: ((id, d) =>
            window.supahelp.decideConnectionAction(c.id, id, d)) as Decide,
        })),
      ]
    : [];
  const drafts: DraftActions = {};
  const standalone = groups.map((g) => {
    const render = (
      actions: ConnectionAction[],
      draft?: 'connector' | 'customer',
    ) =>
      actions.length ? (
        <ConnectionReceipts
          key={g.key}
          connection={g.key}
          name={g.name}
          actions={actions}
          draft={draft}
          onDecision={g.decide}
          onReplyOutcome={
            g.key === 'zendesk'
              ? (id, decision) =>
                  window.supahelp.decideZendeskAction(id, decision)
              : undefined
          }
        />
      ) : null;
    const connector = work?.connectorDraft;
    const customer = work?.customerReply;
    const kind =
      g.key === 'zendesk' && customer
        ? 'customer'
        : g.key === connector?.connection
          ? 'connector'
          : undefined;
    const actions = g.actions.filter((action) => action.chatId === chatId);
    const linked = kind
      ? actions.filter((action) => {
          if (action.source || action.draftReview === null) return false;
          if (kind === 'customer' && customer) {
            return (
              action.tool === 'reply_to_ticket' &&
              action.scope === customer.site &&
              (action.draftReview
                ? action.draftReview.version === customer.version
                : action.arguments.ticket_id === customer.ticketId &&
                  action.arguments.body === customer.body)
            );
          }
          if (!connector || action.tool !== connector.operation) return false;
          if (action.draftReview)
            return action.draftReview.version === connector.version;
          // Older approvals have only their turn and reviewed fields.
          return (
            (action.replyIndex === undefined ||
              action.replyIndex === connector.replyIndex) &&
            Object.entries(connector.parameters).every(
              ([key, value]) =>
                JSON.stringify(action.arguments[key]) === JSON.stringify(value),
            )
          );
        })
      : [];
    const current = linked.find((action) => action.draftReview) ?? linked[0];
    if (current && kind) {
      const decision = work?.decision;
      const chosen = decision?.options.find(
        (option) => option.id === decision.outcome?.optionId,
      );
      const answeredDecision =
        kind === 'connector' &&
        chosen &&
        usesDraft(chosen, connector) &&
        (!current.draftReview ||
          current.draftReview.decisionId === decision?.id);
      if (
        answeredDecision ||
        (current.status !== 'cancelled' &&
          current.status !== 'failed' &&
          current.zendeskReview !== 'reply-not-found')
      )
        drafts[kind] = render([current], kind);
      else if (current.status === 'failed')
        drafts[kind === 'connector' ? 'connectorError' : 'customerError'] =
          current.message;
    }
    return (index: number, sourceIndex: number) =>
      render(
        actions.filter(
          (action) =>
            action !== current &&
            !(
              linked.includes(action) &&
              (action.draftReview || action.status === 'cancelled')
            ) &&
            !(
              action.draftReview &&
              !action.draftReview.decisionId &&
              action.status === 'cancelled'
            ) &&
            (action.replyIndex === undefined
              ? anchorOf(action.id, last) === index
              : action.replyIndex === sourceIndex),
        ),
      );
  });
  return {
    drafts,
    renderChatActions: (index: number, sourceIndex: number) =>
      standalone.map((render) => render(index, sourceIndex)),
  };
}
