import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sourceKey,
  type AutoRunSettings,
  type AutoRunSnapshot,
} from '../../../contracts/auto-run';
import type { ModelsSettings } from '../../../contracts/chat';
import { Button } from '../../components/Button';
import { ConnectionLogo } from '../../components/ConnectionLogo';
import { useAccount } from '../accounts/AccountProvider';
import { AddSourceDialog } from './AddSourceDialog';
import { saveSettings, sourceName } from './autoRunModel';
import { ModelPicker } from './Models';
import type { SettingsPage } from './pages';
import { Card, Group, PageHeader, Row } from './parts';

// Settings › Auto run (docs/mockups/auto-run.html). Personal only, so every
// control is the user's to change.
export function AutoRun({ onPage }: { onPage: (page: SettingsPage) => void }) {
  const { snapshot: account, isCurrent } = useAccount();
  const [state, setState] = useState<AutoRunSnapshot>();
  const [models, setModels] = useState<ModelsSettings>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const pending = useRef(false);

  const load = useCallback(async () => {
    const context = account.context;
    try {
      const reply = await window.supahelp.getAutoRun();
      if (!isCurrent(context)) return;
      if (reply.ok) setState(reply.value);
      else setError(reply.error);
    } catch {
      setError('Auto run settings could not load. Try again.');
    }
  }, [account.context.generation, isCurrent]);

  useEffect(() => {
    void load();
    void window.supahelp
      .getModelsSettings()
      .then((reply) => {
        if (!reply.ok) setError(reply.error);
        else if (isCurrent(reply.value.context)) setModels(reply.value);
      })
      .catch(() => setError('Models could not be checked. Try again.'));
  }, [account.context.generation]);

  // One save at a time: a second one would carry the same version.
  const save = async (
    change: Partial<Pick<AutoRunSettings, 'model' | 'sources'>>,
  ) => {
    if (!state || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const context = account.context;
    try {
      const reply = await saveSettings(window.supahelp, state.settings, change);
      if (!isCurrent(context)) return;
      if (reply.ok) setState(reply.value);
      else {
        setError(reply.error);
        // Whatever failed, the stored version may have moved.
        await load();
      }
    } catch {
      setError('Auto run settings could not be saved. Try again.');
      await load();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  if (state && !state.available) return null;
  const sources = state?.settings.sources ?? [];

  return (
    <>
      <PageHeader
        title="Auto run"
        description="New requests from the sources below appear in Cases. When someone clicks Run, Supahelp investigates in the background on their Mac and hands the case back with what it found. It doesn't reply to customers or change anything in other tools."
      />
      {error && (
        <p role="alert" className="m-0 text-bad">
          {error}
        </p>
      )}
      {state && (
        <>
          <Group label="Default model">
            <Card>
              <Row
                title="Model for auto run"
                description="Runs on this Mac use the person's own sign-in from Settings → Models. Any sign-in works, including a Claude or ChatGPT subscription. Subscription runs count against that plan's limits and are subject to the provider's terms."
              >
                <ModelPicker
                  label="Model for auto run"
                  catalog={models}
                  value={state.settings.model}
                  disabled={busy || !models}
                  onChange={(model) => void save({ model })}
                />
              </Row>
            </Card>
          </Group>
          <Group
            label="Sources"
            aside={
              <Button
                kind="secondary"
                disabled={busy}
                onClick={() => setAdding(true)}
              >
                Add source
              </Button>
            }
          >
            <p className="m-0 px-0.5 text-meta text-ink-2">
              Each new ticket in a view, or each new top-level message in a
              channel, becomes a New case. Nothing runs until someone clicks
              Run.
            </p>
            <Card>
              {sources.map((source) => {
                const key = sourceKey(source);
                const name = sourceName(source);
                const zendesk = source.kind === 'zendesk-view';
                const skipped = state.skipped[key] ?? 0;
                return (
                  <Row
                    key={key}
                    lead={
                      <ConnectionLogo
                        id={zendesk ? 'zendesk' : 'slack'}
                        className="size-4"
                      />
                    }
                    title={name}
                    description={`${zendesk ? 'Zendesk view' : 'Slack channel'}${skipped > 0 ? ` · ${skipped} skipped while offline` : ''}`}
                  >
                    <Button
                      kind="ghost"
                      aria-label={`Remove ${name}`}
                      disabled={busy}
                      onClick={() =>
                        void save({
                          sources: sources.filter((s) => sourceKey(s) !== key),
                        })
                      }
                    >
                      Remove
                    </Button>
                  </Row>
                );
              })}
              {!sources.length && (
                <p className="m-0 px-3.5 py-3 text-meta text-ink-3">
                  No sources yet.
                </p>
              )}
            </Card>
          </Group>
          {adding && (
            <AddSourceDialog
              settings={state.settings}
              onCancel={() => setAdding(false)}
              onAdd={(added) => {
                setAdding(false);
                void save({ sources: [...sources, ...added] });
              }}
              onOpenConnections={() => onPage('connections')}
            />
          )}
        </>
      )}
    </>
  );
}
