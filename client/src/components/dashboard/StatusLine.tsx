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
    negative: { box: 'border-[var(--error-border)] bg-[var(--error-bg)]', icon: 'bg-[var(--bg-surface)] text-[var(--error)]' },
    attention: { box: 'border-[var(--warning-border)] bg-[var(--warning-bg)]', icon: 'bg-[var(--bg-surface)] text-[var(--warning)]' },
    positive: { box: 'border-[var(--border-subtle)] bg-[var(--bg-surface)]', icon: 'bg-[var(--success-bg)] text-[var(--success)]' },
  }[tone];
  return (
    <div
      role="status"
      data-status-line={lead?.tone || 'calm'}
      className={cn('flex items-center gap-4 rounded-xl border px-4 py-3.5 shadow-[var(--shadow-card)]', tint.box)}
    >
      <span className={cn('flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg shadow-[var(--shadow-sm)]', tint.icon)}>
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-strong font-semibold text-[var(--text-primary)] truncate">{title}</p>
        {(detail || pilot.length > 0) && (
          <p className="mt-0.5 text-body text-[var(--text-secondary)] truncate">
            {detail}
            {detail && pilot.length > 0 && <span className="mx-1.5 text-[var(--text-muted)]">·</span>}
            {pilot.length > 0 && (
              <Link to="/email-accounts?tab=autopilot" className="hover:text-[var(--text-primary)]" data-autopilot-note>
                <span className="font-medium text-[var(--text-primary)]">Autopilot</span> {pilot.join(', ')}{lead ? '' : '. Your campaigns keep sending.'}
              </Link>
            )}
          </p>
        )}
      </div>
      {lead && (
        <Link to={lead.to} className="btn-secondary flex-shrink-0">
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
