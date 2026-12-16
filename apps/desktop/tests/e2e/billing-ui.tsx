// Controlled renderer fixture: no provider login, network or payment execution.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import {
  AccountProvider,
  useAccount,
} from '../../src/renderer/features/accounts/AccountProvider';
import { TrialNotice } from '../../src/renderer/features/accounts/TrialNotice';
import { SettingsView } from '../../src/renderer/features/settings/SettingsView';
import {
  OrganizationSwitcher,
  WorkspaceSwitcher,
} from '../../src/renderer/layout/WorkspaceSwitcher';
import '../../src/renderer/styles/index.css';

const ok = (value) => Promise.resolve({ ok: true, value });
const image = (color) => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, 8, 8);
  return canvas.toDataURL('image/jpeg');
};
const trialExpiry = new Date(Date.now() + 12 * 3600000).toISOString();
const org = {
  id: 'org',
  name: 'Acme',
  ownerId: 'owner',
  access: 'active',
  source: 'trial',
  capacity: 5,
  assigned: 1,
  reserved: 0,
  expiresAt: '2099-01-01T00:00:00Z',
};
let snapshot, billing, listener, calls, reads, billingTarget;
let generation = 0;
const root = createRoot(document.getElementById('root'));
const emit = (change = {}) => {
  snapshot = { ...snapshot, ...change, revision: snapshot.revision + 1 };
  listener?.(snapshot);
};
window.supahelp = {
  getAccount: () => ok(snapshot),
  onAccountChanged: (fn) => {
    listener = fn;
    return () => {
      listener = undefined;
    };
  },
  getBilling: () => {
    reads++;
    return ok(billing);
  },
  previewBillingCapacity: (_organizationId, capacity) =>
    ok({
      id: 'seat-preview',
      capacity,
      currency: 'usd',
      amount: 2000,
      effectiveAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    }),
  refreshAccount: () => {
    emit();
    return ok(snapshot);
  },
  selectWorkspace: (context) => {
    emit({
      context: { ...snapshot.context, generation: ++generation, context },
    });
    return ok({});
  },
  signInAccount: () => {
    calls.push('sign-in');
    return ok({});
  },
  createOrganization: () => {
    snapshot.view.organizations = [{ ...org }];
    emit();
    return ok({ organizationId: org.id });
  },
  changeIndividualBilling: (action) => {
    calls.push(`individual:${action}`);
    if (action === 'trial') {
      snapshot.view.individualBilling = {
        ...snapshot.view.individualBilling,
        trialEndsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        canSubscribe: true,
      };
      emit({ personalReadOnly: false });
    }
    return ok({ opened: action !== 'trial' });
  },
  exportPersonalWork: () => {
    calls.push('individual:export');
    return ok({ saved: true });
  },
  changeBilling: (request) => {
    calls.push(request);
    return ok({
      opened: ['checkout', 'portal', 'capacity'].includes(request.action),
    });
  },
};
function TrialFixture({ onBilling }) {
  const { snapshot } = useAccount();
  return (
    snapshot.view && <TrialNotice view={snapshot.view} onBilling={onBilling} />
  );
}
function Fixture({ trialNotice }) {
  const [page, setPage] = useState('billing');
  return (
    <AccountProvider>
      <div className="flex h-screen flex-col bg-canvas text-ink p-6">
        <header className="mb-3 flex justify-between">
          <WorkspaceSwitcher onContextChange={async () => true} />
          <OrganizationSwitcher
            onBilling={(id) => {
              billingTarget = id;
              setPage('billing');
            }}
            onNewOrganization={() => setPage('new-organization')}
            onContextChange={async () => true}
          />
        </header>
        {trialNotice && (
          <TrialFixture
            onBilling={(id) => {
              billingTarget = id;
            }}
          />
        )}
        <SettingsView page={page} onPage={setPage} />
      </div>
    </AccountProvider>
  );
}
let key = 0;
window.billingTest = {
  reset(mode = 'owner') {
    calls = [];
    reads = 0;
    billingTarget = undefined;
    const member = mode === 'member' || mode === 'trial-member';
    snapshot = {
      revision: 1,
      context: {
        generation: ++generation,
        accountId: mode === 'signed-out' ? null : member ? 'member' : 'owner',
        context: { kind: 'personal' },
      },
      status: mode === 'signed-out' ? 'signed-out' : 'ready',
      view:
        mode === 'signed-out'
          ? null
          : {
              account: {
                id: member ? 'member' : 'owner',
                email: member ? 'member@example.test' : 'owner@example.test',
              },
              organizations: mode === 'no-org' ? [] : [{ ...org }],
              workspaces:
                mode === 'icon-switcher'
                  ? [
                      {
                        id: 'workspace',
                        organizationId: 'org',
                        name: 'General',
                        role: 'admin',
                      },
                      {
                        id: 'escalations',
                        organizationId: 'org',
                        name: 'Escalations',
                        role: 'member',
                      },
                      {
                        id: 'care',
                        organizationId: 'harbor',
                        name: 'Customer Care',
                        role: 'member',
                      },
                    ]
                  : [],
            },
      members: [],
      invitations: [],
    };
    if (mode.startsWith('individual-')) {
      snapshot.individualBillingRequired = true;
      snapshot.personalReadOnly = mode !== 'individual-team';
      snapshot.view.organizations = [];
      snapshot.view.individualBilling = {
        trialEndsAt:
          mode === 'individual-ended' ? '2020-01-01T00:00:00Z' : null,
        paidUntil: null,
        teamUntil: mode === 'individual-team' ? '2099-01-01T00:00:00Z' : null,
        verifiedUntil: null,
        canSubscribe: mode === 'individual-ended',
        hasSubscription: mode === 'individual-team',
        cancelAtPeriodEnd: false,
      };
    }
    if (mode === 'expired')
      snapshot.view.organizations[0].expiresAt = '2020-01-01T00:00:00Z';
    if (mode.startsWith('trial-')) {
      const trial = snapshot.view.organizations[0];
      trial.expiresAt = trialExpiry;
      if (mode === 'trial-ended') trial.access = 'read-only';
      if (mode === 'trial-member') {
        trial.expiresAt = '2026-12-01T00:00:00Z';
        trial.access = 'read-only';
      }
      if (mode === 'trial-renewing') trial.trialWillRenew = true;
    }
    if (mode === 'icon-switcher') {
      snapshot.view.organizations[0].icon = image('red');
      snapshot.view.organizations.push(
        { ...org, id: 'harbor', name: 'Harbor', access: 'read-only' },
        { ...org, id: 'setup', name: 'Relay', access: 'setup' },
      );
    }
    billing = {
      enabled: mode !== 'disabled',
      trialAvailable: false,
      status: mode === 'paid' ? 'active' : 'none',
      capacity: 5,
      pendingCapacity: null,
      pendingAt: null,
      cancelAtPeriodEnd: false,
      hasSubscription: mode === 'paid',
      reviewRequired: false,
      pendingAction: false,
    };
    root.render(
      <Fixture
        key={++key}
        trialNotice={mode.startsWith('trial-') || mode === 'individual-ended'}
      />,
    );
  },
  confirm(status = 'trialing', capacity = 5) {
    billing = { ...billing, hasSubscription: true, status, capacity };
    if (status === 'active') {
      snapshot.view.organizations[0].source = 'paid';
      snapshot.view.organizations[0].capacity = capacity;
    }
    window.dispatchEvent(new Event('focus'));
  },
  setIcon(color) {
    snapshot.view.organizations[0].icon = image(color);
    emit();
  },
  calls: () => calls,
  reads: () => reads,
  billingTarget: () => billingTarget,
};
window.billingTest.reset();
