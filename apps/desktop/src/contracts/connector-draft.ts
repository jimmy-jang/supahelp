import type { ConnectorDraft } from './chat';

export const CONNECTOR_DRAFT_TEXT_LIMIT = 12000;

export function connectorDraftEditableFields(draft: ConnectorDraft) {
  const { operation, parameters } = draft;
  const body = [
    'body',
    'text',
    'message',
    'content',
    'comment',
    'description',
  ].find((key) => typeof parameters[key] === 'string');
  const title =
    operation === 'create_google_doc'
      ? 'name'
      : ['send_mail', 'reply_to_mail', 'send_message'].includes(operation)
        ? 'subject'
        : 'title';
  return {
    body,
    title: typeof parameters[title] === 'string' ? title : undefined,
    team:
      draft.connection === 'linear' &&
      ['save_issue', 'create_issue', 'update_issue'].includes(operation) &&
      typeof parameters.team === 'string'
        ? 'team'
        : undefined,
  };
}

export type ConnectorDraftTeam = { value: string; label: string };
