import { createHash } from 'node:crypto';

export type MailTarget = { key: string; address: string };
export type MailFolder = { id: string; name: string; target: MailTarget };
export type MailMessage = {
  id: string;
  receivedAt: number;
  subject?: string;
  text?: string;
};
export type MailWindow = { after: number; through: number; page?: string };
export type MailPage = { messages: MailMessage[]; next?: string };

export const mailTarget = (
  identity: string[],
  address: string,
): MailTarget => ({
  key: createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
  address,
});

export const isMailId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_+=/-]{1,512}$/.test(value);
