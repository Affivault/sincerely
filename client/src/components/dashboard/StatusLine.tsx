import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, XCircle, ShieldCheck, ArrowRight } from 'lucide-react';
import { systemApi } from '../../api/system.api';
import { autopilotApi } from '../../api/autopilot.api';
import { smtpApi } from '../../api/smtp.api';
import { autopilotBits } from './autopilotBits';
import { cn } from '../../lib/utils';

/** Below this a mailbox's health is worth a word on Home. */
const LOW_HEALTH = 50;

/**
 * One line at the top of Home for everything about the machinery: a job
 * or campaign that stopped, a mailbox whose health is low, and what the
 * deliverability autopilot is doing. It used to be up to three stacked
 * banners; now the most serious one leads and the autopilot rides along.
 * Nothing at all when there is nothing to say.
 */
export function StatusLine() {
  const { data: system } = useQuery({ queryKey: ['system-status'], queryFn: systemApi.status, staleTime: 60_000, meta: { silentError: true } });
  const { data: autopilot } = useQuery({ queryKey: ['autopilot'], queryFn: autopilotApi.status, staleTime: 60_000, meta: { silentError: true } });
  const { data: accounts } = useQuery({ queryKey: ['smtp-accounts'], queryFn: () => smtpApi.list(), staleTime: 5 * 60_000, meta: { silentError: true } });

  const low = (accounts || []).filter((a: any) => a.is_active && a.health_score < LOW_HEALTH);
  const pilot = autopilotBits(autopilot);

  let lead: { tone: 'down' | 'warn' | 'calm'; text: string; to: string } | null = null;
  if (system && system.level !== 'ok') {
    lead = { tone: system.level === 'down' ? 'down' : 'warn', text: system.headline, to: '/system' };
  } else if (low.length) {
    lead = {
      tone: 'warn',
      text: `${low.length === 1 ? `${low[0].label || low[0].email_address} has` : `${low.length} mailboxes have`} low health - sending from ${low.length === 1 ? 'it is' : 'them is'} being held back`,
      to: '/email-accounts',
    };
  }
  if (!lead && !pilot.length) return null;

  const Icon = lead?.tone === 'down' ? XCircle : lead ? AlertTriangle : ShieldCheck;
  const tone = lead?.tone === 'down' ? 'negative' : lead ? 'attention' : 'positive';
  // "3 things need a look - starting with: X" reads as a title and a detail.
  const [title, detail] = lead ? splitHeadline(lead.text) : ['Everything is running', ''];
  const tint = {
    negative: 'text-[var(--error)]',
    attention: 'text-[var(--warning)]',
    positive: 'text-[var(--success)]',
  }[tone];
  // One calm row on the page, like any other card: the icon carries the
  // tone, the words say what it is, and one button goes to fix it.
  return (
    <div
      role="status"
      data-status-line={lead?.tone || 'calm'}
      className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2.5 pl-4 pr-2.5 shadow-[var(--shadow-sm)]"
    >
      <Icon className={cn('h-4 w-4 flex-shrink-0', tint)} />
      <p className="min-w-0 flex-1 truncate text-strong text-[var(--text-tertiary)]">
        <span className="font-semibold text-[var(--text-primary)]">{title}</span>
        {detail && <span className="ml-2 text-[var(--text-secondary)]">{detail}</span>}
        {pilot.length > 0 && (
          <Link to="/email-accounts?tab=autopilot" className="ml-3 hover:text-[var(--text-primary)]" data-autopilot-note>
            <span className="font-medium text-[var(--text-secondary)]">Autopilot</span> {pilot.join(', ')}{lead ? '' : '. Your campaigns keep sending.'}
          </Link>
        )}
      </p>
      {lead && (
        <Link to={lead.to} className="btn-secondary h-8 flex-shrink-0">
          Review <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

function splitHeadline(text: string): [string, string] {
  const m = text.match(/^(.*?)\s+-\s+starting with:?\s*(.*)$/i);
  if (m) return [m[1], m[2].charAt(0).toUpperCase() + m[2].slice(1)];
  return [text, ''];
}
