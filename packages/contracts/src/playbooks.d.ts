export type PlaybookContent = {
  title: string;
  markdown: string;
};

export type PlaybookRecord = {
  id: string;
  workspaceId: string;
  ownerId: string;
  securityGeneration?: number;
  version: number;
  published?: PlaybookContent;
  draft?: PlaybookContent;
  publishedAt?: string;
  publishedBy?: string;
  updatedAt: string;
  draftFrom?: string;
  /** Case the Playbook was first drafted from; survives publish. */
  sourceCaseId?: string;
  draftBaseVersion?: number;
  history?: { at: string; content: PlaybookContent; authorId?: string }[];
};

export type PublicationRef = { id: string; version: number };

export type PublishedPlaybook = {
  ref: PublicationRef;
  title: string;
  text: string;
  maintainedBy: string;
  audience: 'organization';
  publishedAt: string;
  localPlaybookId?: string;
};

export type PublicationTarget = { kind: 'case' | 'request'; id: string };

export type PublicationResults = {
  search: { items: PublishedPlaybook[]; more: boolean };
  read: PublishedPlaybook;
  use: PublishedPlaybook;
  used: { items: { ref: PublicationRef; title?: string; proposed: boolean }[] };
  publish: PublishedPlaybook;
  withdraw: { withdrawn: true };
  manage: {
    canPublish: boolean;
    current: PublishedPlaybook | null;
    proposals: { version: number; text: string; proposedAt: string }[];
  };
  propose: { submitted: true };
};

export type PublicationCommand =
  | { action: 'search'; query: string }
  | { action: 'read'; ref: PublicationRef }
  | { action: 'use'; ref: PublicationRef; target: PublicationTarget }
  | { action: 'used'; target: PublicationTarget }
  | {
      action: 'publish';
      commandId: string;
      sourceId: string;
      sourceVersion: number;
      generation: number;
      reviewed: true;
      title: string;
      text: string;
    }
  | { action: 'withdraw'; sourceId: string; ref: PublicationRef }
  | { action: 'manage'; sourceId: string }
  | { action: 'propose'; ref: PublicationRef; target: PublicationTarget; text: string };
