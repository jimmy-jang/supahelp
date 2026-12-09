import type { Conversation } from '../../../contracts/chat.ts';
import { connectionCatalog } from '../../fixtures/connections.ts';
import { toolTitle } from './action-fields.ts';

export function stepConnector(server: string) {
  if (
    [
      'supahelp-chat',
      'supahelp-case',
      'supahelp-playbooks',
      'supahelp-project',
    ].includes(server)
  )
    return undefined;
  const id = server.replaceAll('_', '-');
  const name =
    connectionCatalog.find((item) => item.id === id)?.name ??
    id.charAt(0).toUpperCase() + id.slice(1);
  return { id, name };
}

/** Turns the tool a running reply is calling into a short status and a logo id. */
export function stepLabel({
  server,
  tool,
}: NonNullable<Conversation['step']>): { text: string; logo: string } {
  if (server === 'supahelp-chat') {
    switch (tool) {
      case 'get_chat_work':
        return { text: 'Checking your draft…', logo: '' };
      case 'save_zendesk_reply':
        return { text: 'Saving your reply draft…', logo: '' };
      case 'propose_zendesk_reply':
        return { text: 'Preparing your reply for approval…', logo: '' };
      case 'start_investigation':
        return { text: 'Planning the investigation…', logo: '' };
      case 'update_plan':
        return { text: 'Updating the plan…', logo: '' };
      case 'propose_decision':
        return { text: 'Preparing a decision…', logo: '' };
      default:
        return { text: 'Working on your request…', logo: '' };
    }
  }
  if (server === 'supahelp-case')
    return {
      text: tool === 'read_case' ? 'Reading the case…' : 'Updating the case…',
      logo: '',
    };
  if (server === 'supahelp-project')
    return {
      text:
        tool === 'search_project'
          ? 'Searching the project…'
          : tool === 'read_project_file'
            ? 'Reading a project file…'
            : 'Reviewing a project file change…',
      logo: '',
    };
  if (server === 'supahelp-playbooks')
    return {
      text:
        tool === 'save_playbook_draft'
          ? 'Saving Playbook draft…'
          : tool === 'request_playbook_action'
            ? 'Preparing Playbook action…'
            : 'Looking up Playbooks…',
      logo: '',
    };
  const connector = stepConnector(server);
  return connector
    ? { text: `${connector.name} · ${toolTitle(tool)}…`, logo: connector.id }
    : { text: 'Working on your request…', logo: '' };
}
