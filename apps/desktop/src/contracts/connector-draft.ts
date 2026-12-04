export function connectorDraftTextField(parameters: Record<string, unknown>) {
  return ['body', 'text', 'message', 'content', 'comment', 'description'].find(
    (key) => typeof parameters[key] === 'string',
  );
}
