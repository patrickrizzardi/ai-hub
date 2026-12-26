import type { ReactElement, ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import type { IconName } from '@/components/ui/Icon';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import {
  hubChoiceNames,
  hubListNames,
  hubSettingNames,
  hubToggleNames,
} from '@shared/validation/HubSettings';

import { useAccounts, useSecrets } from '../secrets/api/queries';
import { useBackup } from '../backup/api/queries';
import { useMcpServers } from '../mcpServers/api/queries';
import { useServiceInstances } from '../services/api/queries';
import { useToolchainsView } from '../toolchains/api/queries';
import { toolchainCounts } from '../toolchains/logic/summary';
import { secretsSummary } from '../secrets/logic/summary';

const itemLook =
  'grid gap-1 rounded-control py-[9px] pr-2.5 text-fg no-underline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-acc';

/** The selected row gets the raised fill and a cyan left edge, as every list marks location. */
const placeLook = (active: boolean): string =>
  active
    ? 'mr-2 rounded-l-none bg-hover pl-[18px] shadow-[inset_2px_0_0_var(--color-acc)]'
    : 'mx-2 pl-2.5 hover:bg-surface-2';

/** One line of the sidebar: icon, name, a count, and what the page holds. */
const ItemBody = ({
  icon,
  label,
  hint,
  active,
  count,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly hint: string;
  readonly active: boolean;
  readonly count?: ReactNode;
}): ReactElement => (
  <>
    <span className="flex items-center gap-2">
      <Icon name={icon} size={15} className={active ? 'text-acc' : 'text-dim'} />
      <b className={cx('flex-1 text-row leading-normal font-medium', !active && 'text-dim')}>
        {label}
      </b>
      {count}
    </span>
    <span className="pl-[23px] text-small leading-[1.3] text-dim max-[760px]:hidden">{hint}</span>
  </>
);

const SideItem = ({
  to,
  icon,
  label,
  hint,
  count,
}: {
  readonly to: string;
  readonly icon: IconName;
  readonly label: string;
  readonly hint: string;
  readonly count?: ReactNode;
}): ReactElement => (
  <NavLink to={to} className={({ isActive }) => cx(itemLook, placeLook(isActive))}>
    {({ isActive }) => (
      <ItemBody icon={icon} label={label} hint={hint} active={isActive} count={count} />
    )}
  </NavLink>
);

/** How many settings the Limits page lists, beside its name. */
const settingCount =
  hubSettingNames.length + hubListNames.length + hubChoiceNames.length + hubToggleNames.length;

/**
 * The amber count beside Secrets: the gaps and the values that are due, or nothing. Colour is not
 * the only cue (a warning mark leads the number), and the words "need you" are text a screen
 * reader reads in the link's name, not an attribute on a plain span.
 */
const SecretsCount = (): ReactElement | null => {
  const secrets = useSecrets();
  const accounts = useAccounts();
  if (secrets.data === undefined || accounts.data === undefined) {
    return null;
  }
  const { required, expiring } = secretsSummary(secrets.data, accounts.data);
  const waiting = required + expiring;
  return waiting === 0 ? null : (
    <Badge tone="warn" size="sm" mono>
      <Icon name="warn" size={10} />
      <span aria-hidden="true">{waiting}</span>
      <span className="sr-only">{waiting} need you</span>
    </Badge>
  );
};

/**
 * The red count beside Services: the instances whose last start failed, or nothing. As with the
 * Secrets count, a warning mark leads the number, so colour is not the only cue.
 */
const ServicesCount = (): ReactElement | null => {
  const instances = useServiceInstances();
  const failed = instances.data?.filter((instance) => instance.state === 'failed').length ?? 0;
  return failed === 0 ? null : (
    <Badge tone="crit" size="sm" mono>
      <Icon name="warn" size={10} />
      <span aria-hidden="true">{failed}</span>
      <span className="sr-only">{failed} failed</span>
    </Badge>
  );
};

/**
 * The red count beside Toolchains: the versions whose last install failed, or nothing. A warning
 * mark leads the number, as in the Services count.
 */
const ToolchainsCount = (): ReactElement | null => {
  const view = useToolchainsView();
  const failed = view.data === undefined ? 0 : toolchainCounts(view.data.toolchains).failed;
  return failed === 0 ? null : (
    <Badge tone="crit" size="sm" mono>
      <Icon name="warn" size={10} />
      <span aria-hidden="true">{failed}</span>
      <span className="sr-only">{failed} failed</span>
    </Badge>
  );
};

/**
 * The red count beside MCP servers: the servers whose last Test failed, or nothing. A warning mark
 * leads the number, as in the Services count.
 */
const McpServersCount = (): ReactElement | null => {
  const servers = useMcpServers();
  const failed = servers.data?.filter((server) => server.testResult?.ok === false).length ?? 0;
  return failed === 0 ? null : (
    <Badge tone="crit" size="sm" mono>
      <Icon name="warn" size={10} />
      <span aria-hidden="true">{failed}</span>
      <span className="sr-only">{failed} failed</span>
    </Badge>
  );
};

/**
 * The Backups entry, which only the hub admin gets: it is rendered once the hub has answered the
 * backup read, and a 403 (or any failure, or no answer yet) leaves the sidebar with no sign of it.
 */
const BackupsItem = (): ReactElement | null => {
  const backup = useBackup();
  return backup.data === undefined ? null : (
    <li>
      <SideItem
        to="/settings/backups"
        icon="upload"
        label="Backups"
        hint="Daily database copy to S3"
      />
    </li>
  );
};

/**
 * Settings: a sidebar of its pages (Limits, Secrets, Services, Toolchains, MCP servers, Backups for the admin and Account) beside the
 * page in the address. The sidebar shows only inside Settings; on a phone it stacks above the page.
 */
export const SettingsLayout = (): ReactElement => (
  <div className="grid min-h-full grid-cols-[232px_minmax(0,1fr)] gap-px bg-line-solid max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_1fr]">
    <nav aria-label="Settings" className="flex flex-col bg-rail">
      <div className="grid gap-[7px] border-b border-line px-3.5 pt-3 pb-2.5">
        <h2 className="m-0 text-[15px] leading-[1.25] font-semibold tracking-[-0.01em]">
          Settings
        </h2>
        <p className="m-0 text-label leading-[1.45] text-dim">
          How the whole hub runs, and what it signs in with.
        </p>
      </div>
      <ul className="m-0 grid list-none gap-0.5 p-0 pt-1.5 pb-3 max-[760px]:pb-2">
        <li>
          <SideItem
            to="/settings/limits"
            icon="settings"
            label="Limits"
            hint="Run time, spend and size caps"
            count={
              <span className="font-mono text-meta leading-none text-dim">{settingCount}</span>
            }
          />
        </li>
        <li>
          <SideItem
            to="/settings/secrets"
            icon="key"
            label="Secrets"
            hint="Accounts, keys and tokens"
            count={<SecretsCount />}
          />
        </li>
        <li>
          <SideItem
            to="/settings/services"
            icon="database"
            label="Services"
            hint="Databases and caches"
            count={<ServicesCount />}
          />
        </li>
        <li>
          <SideItem
            to="/settings/toolchains"
            icon="layers"
            label="Toolchains"
            hint="Languages and tools for agents"
            count={<ToolchainsCount />}
          />
        </li>
        <li>
          <SideItem
            to="/settings/mcp"
            icon="hub"
            label="MCP servers"
            hint="Remote tools and databases for agents"
            count={<McpServersCount />}
          />
        </li>
        <BackupsItem />
        <li>
          <SideItem
            to="/settings/account"
            icon="user"
            label="Account"
            hint="Your sign-in to this hub"
          />
        </li>
      </ul>
    </nav>
    <div className="min-w-0 bg-region">
      <Outlet />
    </div>
  </div>
);
