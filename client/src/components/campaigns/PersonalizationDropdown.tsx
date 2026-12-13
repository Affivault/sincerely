import { useState, useRef, useEffect } from 'react';
import { ChevronDown, User, Building2, Briefcase, Mail, Phone, Globe, Linkedin, Hash, Sparkles, MapPin, Globe2, Shuffle, Repeat, PenLine } from 'lucide-react';

export interface MergeTag {
  label: string;
  value: string;
  icon: React.ElementType;
  category: string;
  description: string;
}

const MERGE_TAGS: MergeTag[] = [
  // Contact Info
  { label: 'First Name', value: '{{first_name}}', icon: User, category: 'Contact', description: 'Contact\'s first name' },
  { label: 'Last Name', value: '{{last_name}}', icon: User, category: 'Contact', description: 'Contact\'s last name' },
  { label: 'Full Name', value: '{{full_name}}', icon: User, category: 'Contact', description: 'First + last name' },
  { label: 'Email', value: '{{email}}', icon: Mail, category: 'Contact', description: 'Contact\'s email address' },
  { label: 'Phone', value: '{{phone}}', icon: Phone, category: 'Contact', description: 'Contact\'s phone number' },
  { label: 'City', value: '{{city}}', icon: MapPin, category: 'Contact', description: 'Contact\'s city' },
  { label: 'Country', value: '{{country}}', icon: Globe2, category: 'Contact', description: 'Contact\'s country' },

  // Professional
  { label: 'Company', value: '{{company}}', icon: Building2, category: 'Professional', description: 'Company name' },
  { label: 'Job Title', value: '{{job_title}}', icon: Briefcase, category: 'Professional', description: 'Job title or role' },
  { label: 'Website', value: '{{website}}', icon: Globe, category: 'Professional', description: 'Website URL' },
  { label: 'LinkedIn', value: '{{linkedin_url}}', icon: Linkedin, category: 'Professional', description: 'LinkedIn profile URL' },

  { label: 'Location', value: '{{location}}', icon: MapPin, category: 'Professional', description: 'Full location, as imported' },
  { label: 'Industry', value: '{{industry}}', icon: Briefcase, category: 'Professional', description: 'Their industry, as imported' },
  { label: 'Company Size', value: '{{company_size}}', icon: Building2, category: 'Company', description: 'Headcount band, e.g. 11-50' },
  { label: 'Company Industry', value: '{{company_industry}}', icon: Building2, category: 'Company', description: 'What the company does' },
  { label: 'Company Location', value: '{{company_location}}', icon: MapPin, category: 'Company', description: 'Where the company is based' },
  { label: 'Company Website', value: '{{company_website}}', icon: Globe, category: 'Company', description: 'The company site (or their own)' },
  { label: 'Company LinkedIn', value: '{{company_linkedin}}', icon: Linkedin, category: 'Company', description: 'Company page on LinkedIn' },
  { label: 'Company Phone', value: '{{company_phone}}', icon: Phone, category: 'Company', description: 'Head office number' },

  // You — filled from your profile at send time
  { label: 'Your Name', value: '{{sender_name}}', icon: User, category: 'You', description: 'Your name, from Settings' },
  { label: 'Your First Name', value: '{{sender_first_name}}', icon: User, category: 'You', description: 'Just your first name' },
  { label: 'Your Company', value: '{{sender_company}}', icon: Building2, category: 'You', description: 'Your company, from Settings' },
  { label: 'Your Email', value: '{{sender_email}}', icon: Mail, category: 'You', description: 'The mailbox this sends from' },
  { label: 'Your Signature', value: '{{signature}}', icon: PenLine, category: 'You', description: 'The signature of the mailbox that sends it, so it changes with the sender' },

  // Custom
  { label: 'Custom Field 1', value: '{{custom_field_1}}', icon: Hash, category: 'Custom', description: 'First custom field on the contact' },
  { label: 'Custom Field 2', value: '{{custom_field_2}}', icon: Hash, category: 'Custom', description: 'Second custom field on the contact' },

  // Dynamic
  { label: 'Unsubscribe Link', value: '{{unsubscribe_link}}', icon: Sparkles, category: 'Dynamic', description: 'Opt-out link' },
];

/* Two things the tag list can't express on its own, and both change what
   actually lands in the inbox — so they're spelled out rather than left to
   be discovered by a prospect. */
const WRITING_TIPS = [
  {
    icon: Shuffle,
    title: 'Fallbacks',
    body: 'Write {{first_name | there}} and a contact with no first name gets “there” instead of a blank — no more “Hi ,”.',
  },
  {
    icon: Repeat,
    title: 'Spintax',
    body: '{Hi|Hey|Hello} sends one wording per recipient, so a large campaign doesn’t leave a thousand identical emails.',
  },
];

interface PersonalizationDropdownProps {
  onInsert: (tag: string) => void;
  variant?: 'button' | 'icon' | 'chip';
}

export function PersonalizationDropdown({ onInsert, variant = 'button' }: PersonalizationDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Placed against the window, not the editor panel: the panel is narrow and
  // clips what overflows it, which cut the menu's names in half.
  const [place, setPlace] = useState<{ top: number; right: number; width: number; maxHeight: number } | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const r = dropdownRef.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(416, r.right - 16);
      // `fixed` is relative to the window - unless an ancestor has a
      // transform or filter (a modal mid-animation), which makes it the frame
      // instead. Measure from that frame so the menu lands under the button.
      let frame = { top: 0, right: window.innerWidth };
      for (let el = dropdownRef.current?.parentElement; el; el = el.parentElement) {
        const cs = getComputedStyle(el);
        if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' || /transform|filter/.test(cs.willChange)) {
          const fr = el.getBoundingClientRect();
          frame = { top: fr.top, right: fr.right };
          break;
        }
      }
      setPlace({
        top: r.bottom + 8 - frame.top,
        right: Math.max(8 - (window.innerWidth - frame.right), frame.right - r.right),
        width,
        maxHeight: Math.max(240, window.innerHeight - r.bottom - 100),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredTags = MERGE_TAGS.filter(
    (tag) =>
      tag.label.toLowerCase().includes(search.toLowerCase()) ||
      tag.value.toLowerCase().includes(search.toLowerCase()) ||
      tag.category.toLowerCase().includes(search.toLowerCase())
  );

  const categories = [...new Set(filteredTags.map((t) => t.category))];

  const handleInsert = (tag: MergeTag) => {
    onInsert(tag.value);
    setIsOpen(false);
    setSearch('');
  };

  return (
    <div className="relative" ref={dropdownRef}>
      {variant === 'button' ? (
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-strong font-medium text-[var(--text-primary)] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg hover:bg-[var(--bg-hover)] hover:border-[var(--border-default)] transition-all duration-200"
        >
          <Sparkles className="h-4 w-4" />
          Personalize
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      ) : variant === 'chip' ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setIsOpen(!isOpen)}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md text-caption font-medium text-[var(--indigo-text)] hover:bg-[var(--indigo-subtle)] transition-colors"
        >
          All fields
          <ChevronDown className={`h-3 w-3 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      ) : (
        <button aria-label="Insert personalization"
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="p-2 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] rounded-lg transition-colors"
          title="Insert personalization"
        >
          <Sparkles className="h-4 w-4" />
        </button>
      )}

      {isOpen && (
        <div
          style={place ? { position: 'fixed', top: place.top, right: place.right, width: place.width, marginTop: 0 } : undefined}
          className="absolute right-0 top-full mt-2 w-[min(26rem,calc(100vw-2rem))] bg-[var(--bg-surface)] rounded-xl border border-[var(--border-subtle)] shadow-xl z-50 animate-fade-in overflow-hidden">
          {/* Search */}
          <div className="p-3 border-b border-[var(--border-subtle)]">
            <input
              type="text"
              placeholder="Search personalizations..."
              aria-label="Search personalizations"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full h-9 px-3 text-strong rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] focus:border-[var(--border-default)] focus:bg-[var(--bg-surface)] focus:outline-none focus:ring-2 focus:ring-[color:color-mix(in_srgb,var(--text-primary)_10%,transparent)] transition-all"
              autoFocus
            />
          </div>

          {/* Tags list: one roomy row per tag - name and tag on one line,
              what it fills in underneath, never cut off. */}
          <div className="overflow-y-auto pb-2" style={{ maxHeight: Math.min(448, place?.maxHeight ?? 448) }}>
            {categories.map((category) => (
              <div key={category} className="pt-1">
                <p className="sticky top-0 z-[1] bg-[var(--bg-surface)] px-4 pt-3 pb-1.5 text-micro font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                  {category}
                </p>
                <div className="px-2">
                  {filteredTags
                    .filter((t) => t.category === category)
                    .map((tag) => (
                      <button
                        key={tag.value}
                        type="button"
                        onClick={() => handleInsert(tag)}
                        className="w-full flex items-start gap-3 rounded-lg px-2.5 py-2.5 hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] focus:outline-none transition-colors text-left"
                      >
                        <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                          <tag.icon className="h-3.5 w-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="text-strong font-medium text-[var(--text-primary)] whitespace-nowrap">{tag.label}</span>
                            <code className="min-w-0 truncate text-micro text-[var(--text-tertiary)] font-mono">{tag.value}</code>
                          </span>
                          <span className="mt-0.5 block text-caption text-[var(--text-tertiary)] leading-snug">{tag.description}</span>
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ))}

            {!search && (
              <div className="mt-2 mx-2 border-t border-[var(--border-subtle)] pt-2">
                {WRITING_TIPS.map((tip) => (
                  <div key={tip.title} className="flex items-start gap-3 px-2.5 py-2.5">
                    <span className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-[var(--indigo-subtle)] text-[var(--indigo-text)]">
                      <tip.icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-strong font-medium text-[var(--text-primary)]">{tip.title}</p>
                      <p className="mt-0.5 text-caption text-[var(--text-tertiary)] leading-snug">{tip.body}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {filteredTags.length === 0 && (
              <p className="px-4 py-6 text-strong text-[var(--text-tertiary)] text-center">Nothing matches &ldquo;{search}&rdquo;</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export { MERGE_TAGS };
