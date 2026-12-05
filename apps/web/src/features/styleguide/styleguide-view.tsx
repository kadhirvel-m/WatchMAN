'use client';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, Cctv, Check, Copy, Download, Filter, MapPin, Plus, Search, Settings, Share2, Trash2, UserRound } from 'lucide-react';
import type { Severity } from '@/lib/api/types';
import { ApiError } from '@/lib/api/client';
import { toJson } from '@/lib/api/json';
import { Avatar, AvatarStack } from '@/components/ds/avatar';
import { Badge, SeverityBadge, StatusDot } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { ClientOnly } from '@/components/ds/client-only';
import { AreaTrendChart, ChartLegend, DonutChart, Sparkline, StackedBarChart } from '@/components/ds/charts';
import { Combobox } from '@/components/ds/combobox';
import { CommandPalette } from '@/components/ds/command-palette';
import { Checkbox, Radio, RadioGroup, Slider, Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { DateRangePicker, daysAgo, type DateRangeValue } from '@/components/ds/date-range-picker';
import { ConfirmDialog, Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from '@/components/ds/dialog';
import { Field, Input, Label, Textarea } from '@/components/ds/input';
import { Kbd } from '@/components/ds/kbd';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ds/menu';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ds/popover';
import { Progress, SegmentBar, Stepper } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Drawer, Sheet, SheetContent, SheetTrigger } from '@/components/ds/sheet';
import { EmptyState, ErrorState, PermissionDenied, Skeleton, SkeletonRows } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import { SegmentedControl, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { ThemeToggle } from '@/components/ds/theme';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { Tooltip } from '@/components/ds/tooltip';
import { AlertCard, AlertStatusBadge, VerificationBadge, type AlertLike } from '@/components/wm/alert-card';
import { CameraTile } from '@/components/wm/camera-tile';
import { EscalationProgress } from '@/components/wm/escalation-progress';
import { EventTimelineStrip } from '@/components/wm/event-timeline-strip';
import { LiveWall, type WallCamera, type WallLayout, LayoutSwitch } from '@/components/wm/live-wall';
import { SEVERITY_META, SEVERITY_ORDER } from '@/components/wm/severity';
import { SeverityHeatmap } from '@/components/wm/severity-heatmap';
import { SiteHealthList } from '@/components/wm/site-health-list';
import { VideoPlayer } from '@/components/wm/video-player';

// Rounded so the server render and hydration agree on demo timestamps.
const NOW = Math.floor(Date.now() / 600_000) * 600_000;
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const L = (en: string, ta: string) => toJson({ en, ta });

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-20 border-t border-border py-8 first-of-type:border-t-0 first-of-type:pt-0">
      <div className="mb-5">
        <h2 id={`${id}-h`} className="text-base font-semibold tracking-tight">
          {title}
        </h2>
        {description ? <p className="mt-1 max-w-2xl text-[13px] text-muted-foreground">{description}</p> : null}
      </div>
      <div className="grid gap-6">{children}</div>
    </section>
  );
}

function Demo({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className="min-w-0">
      <h3 className="eyebrow mb-2.5">{title}</h3>
      <div className={className ?? 'flex flex-wrap items-center gap-3'}>{children}</div>
    </div>
  );
}

function Swatch({ name, className, border }: { name: string; className: string; border?: boolean }) {
  return (
    <div className="min-w-0">
      <div className={`h-12 rounded-lg ${className} ${border ? 'ring-1 ring-inset ring-border-strong' : 'ring-1 ring-inset ring-foreground/5'}`} />
      <p className="mt-1.5 truncate font-mono text-[11px] text-muted-foreground">{name}</p>
    </div>
  );
}

const SURFACES: [string, string][] = [['background', 'bg-background'], ['surface', 'bg-surface'], ['surface-2', 'bg-surface-2'], ['surface-3', 'bg-surface-3'], ['inset', 'bg-inset'], ['video', 'bg-video']];
const LINES: [string, string][] = [['border-subtle', 'bg-border-subtle'], ['border', 'bg-border'], ['border-strong', 'bg-border-strong']];
const TEXTS: [string, string][] = [['foreground', 'text-foreground'], ['muted-foreground', 'text-muted-foreground'], ['faint', 'text-faint']];
const BRAND: [string, string][] = [['primary', 'bg-primary'], ['primary-hover', 'bg-primary-hover'], ['accent', 'bg-accent'], ['gold-solid', 'bg-gold-solid'], ['gold', 'bg-gold'], ['gold-muted', 'bg-gold-muted']];
const STATUS: [string, string][] = [['success', 'bg-success'], ['warning', 'bg-warning'], ['destructive', 'bg-destructive'], ['info', 'bg-info'], ['success-bg', 'bg-success-bg'], ['warning-bg', 'bg-warning-bg'], ['destructive-muted', 'bg-destructive-muted'], ['info-bg', 'bg-info-bg']];
const CHART: string[] = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'];

interface Row {
  id: string;
  title: string;
  severity: Severity;
  status: string;
  site: string;
  camera: string;
  minutes: number;
  score: number;
}
const SITES = ['T. Nagar Showroom', 'Mylapore Branch', 'Anna Nagar Showroom'];
const CAMS = ['Main entrance', 'Counter 1 overhead', 'Counter 2 overhead', 'Safe room', 'Billing desk', 'Street view'];
const TITLES = ['Tray out for 14 min', 'Customer alone with open tray', 'Counter unattended', 'Phone use at counter', 'Helmet not removed at entrance', 'Safe opened during allowed hours'];
const SEVS: Severity[] = ['high', 'critical', 'medium', 'low', 'high', 'info'];
const STATUSES = ['open', 'acknowledged', 'false_alarm', 'real_incident', 'resolved'];
const ROWS: Row[] = Array.from({ length: 240 }, (_, i) => ({
  id: `WM-${String(4200 - i)}`,
  title: TITLES[i % TITLES.length]!,
  severity: SEVS[i % SEVS.length]!,
  status: i < 4 ? 'open' : STATUSES[1 + (i % 4)]!,
  site: SITES[i % SITES.length]!,
  camera: CAMS[(i * 5) % CAMS.length]!,
  minutes: 7 + i * 31,
  score: 0.62 + ((i * 37) % 36) / 100,
}));

const SAMPLE_ALERTS: AlertLike[] = [
  { id: '00000000-0000-4000-8008-0000000000a1', severity: 'critical', status: 'open', title: L('Customer alone with open tray', 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக'), site_id: null, camera_id: null, created_at: ago(4), unverified: false, escalation_level: 2, collapsed_count: 0 },
  { id: '00000000-0000-4000-8008-0000000000a2', severity: 'high', status: 'open', title: L('Unverified: Masked person at main entrance', 'சரிபார்க்கப்படவில்லை: முதன்மை நுழைவாயிலில் முகமூடி அணிந்த நபர்'), site_id: null, camera_id: null, created_at: ago(38), unverified: true, escalation_level: 1, collapsed_count: 2 },
  { id: '00000000-0000-4000-8008-0000000000a3', severity: 'medium', status: 'acknowledged', title: L('Counter 1 unattended for 7 min', 'கவுண்டர் 1 7 நிமிடங்களாக கவனிப்பின்றி'), site_id: null, camera_id: null, created_at: ago(126), unverified: false, escalation_level: 1, collapsed_count: 0 },
  { id: '00000000-0000-4000-8008-0000000000a4', severity: 'low', status: 'false_alarm', title: L('Phone use at counter for 3 min', 'கவுண்டரில் 3 நிமிடம் கைப்பேசி பயன்பாடு'), site_id: null, camera_id: null, created_at: ago(300), unverified: false, escalation_level: 1, collapsed_count: 0 },
];

const cam = (n: number, name: string, status: string, kind: string, reason: string | null = null): WallCamera => ({ id: `sg-cam-${n}`, name, status, status_reason: reason, kind, channel: n, last_frame_at: ago(status === 'offline' ? 9 : 0), site_id: 's1' });
const TILES: WallCamera[] = [
  cam(1, 'Main entrance', 'online', 'entrance'),
  cam(2, 'Counter 1 overhead', 'online', 'counter_overhead'),
  cam(3, 'Dock 2', 'degraded', 'dock', 'Bandwidth low: keyframe-only mode'),
  cam(4, 'Back office', 'offline', 'general', 'No frames for 9 min (DVR channel down)'),
  cam(5, 'Locker', 'tampered', 'safe', 'View blocked (brightness drop 92%)'),
  cam(6, 'Main gate ANPR', 'online', 'anpr'),
  cam(7, 'Street view', 'online', 'perimeter'),
  cam(8, 'Safe room', 'online', 'safe'),
];

export function StyleguideView() {
  const t = useTranslations('styleguide');
  const ts = useTranslations('severity');
  const [seg, setSeg] = useState<'24h' | '7d' | '30d'>('7d');
  const [sel, setSel] = useState('tnagar');
  const [combo, setCombo] = useState<string | undefined>('cam2');
  const [checked, setChecked] = useState<boolean | 'indeterminate'>('indeterminate');
  const [radio, setRadio] = useState('whatsapp');
  const [sw, setSw] = useState(true);
  const [slider, setSlider] = useState([60]);
  const [range, setRange] = useState<DateRangeValue>({ from: daysAgo(6), to: new Date() });
  const [palette, setPalette] = useState(false);
  const [wall, setWall] = useState<WallLayout>(4);
  const [order, setOrder] = useState<string[]>([]);

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor('title', { id: 'title', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      helper.accessor('severity', { id: 'severity', filterFn: 'inSet', sortFn: (a, b) => SEVERITY_META[a.original.severity].rank - SEVERITY_META[b.original.severity].rank, cell: (c) => <SeverityBadge severity={c.getValue()} size="sm" /> }),
      helper.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <AlertStatusBadge status={c.getValue()} size="sm" /> }),
      helper.accessor('site', { id: 'site', filterFn: 'inSet' }),
      helper.accessor('camera', { id: 'camera' }),
      helper.accessor('score', { id: 'score', cell: (c) => `${Math.round(c.getValue() * 100)}%` }),
      helper.accessor('minutes', { id: 'age', cell: (c) => (c.getValue() < 60 ? `${c.getValue()} min` : `${Math.round(c.getValue() / 60)} h`) }),
    ],
    [helper],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    title: { label: t('grid.alert'), pinned: true },
    severity: { label: t('grid.severity') },
    status: { label: t('grid.status') },
    site: { label: t('grid.site') },
    camera: { label: t('grid.camera') },
    score: { label: t('grid.score'), align: 'end', csv: (r) => Math.round(r.score * 100) },
    age: { label: t('grid.age'), align: 'end', csv: (r) => r.minutes },
  };

  const bars = useMemo(
    () => Array.from({ length: 14 }, (_, i) => ({ label: `${i + 18} Nov`, title: `${i + 18} Nov`, info: 1 + (i % 3), low: 2 + ((i * 3) % 5), medium: 3 + ((i * 5) % 6), high: 2 + ((i * 7) % 5), critical: i % 4 === 0 ? 2 : i % 3 === 0 ? 1 : 0 })),
    [],
  );
  const series = [...SEVERITY_ORDER].reverse().map((s) => ({ key: s, label: ts(s), color: SEVERITY_META[s].chart }));
  const area = useMemo(() => Array.from({ length: 11 }, (_, i) => ({ label: `${10 + i}:00`, today: Math.round(20 + 28 * Math.sin((i / 10) * Math.PI) + (i % 3) * 4), yesterday: Math.round(16 + 24 * Math.sin(((i + 1) / 11) * Math.PI)) })), []);
  const heat = useMemo(() => ROWS.slice(0, 200).map((r, i) => ({ at: new Date(NOW - ((i * 53) % (7 * 24 * 60)) * 60_000).toISOString(), severity: r.severity })), []);

  const sections: [string, string][] = [
    ['tokens', t('sections.tokens')],
    ['actions', t('sections.actions')],
    ['forms', t('sections.forms')],
    ['navigation', t('sections.navigation')],
    ['feedback', t('sections.feedback')],
    ['overlays', t('sections.overlays')],
    ['data', t('sections.data')],
    ['charts', t('sections.charts')],
    ['watchman', t('sections.watchman')],
  ];

  return (
    <div data-testid="styleguide">
      <PageHeader title={t('title')} description={t('subtitle')} actions={<ThemeToggle />} />
      <nav aria-label={t('contents')} className="scrollbar-none sticky top-14 z-30 -mx-4 mb-8 flex gap-1 overflow-x-auto border-b border-border bg-background/90 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
        {sections.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="shrink-0 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground outline-none hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            {label}
          </a>
        ))}
      </nav>

      {/* Demo timestamps are relative to "now": render after hydration so server and client never disagree. */}
      <ClientOnly fallback={<SkeletonRows rows={6} />}>
      <Section id="tokens" title={t('sections.tokens')} description={t('tokens.hint')}>
        <Demo title={t('tokens.surfaces')} className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          {SURFACES.map(([n, c]) => (
            <Swatch key={n} name={n} className={c} border />
          ))}
        </Demo>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title={t('tokens.brand')} className="grid grid-cols-3 gap-3 sm:grid-cols-6">
            {BRAND.map(([n, c]) => (
              <Swatch key={n} name={n} className={c} />
            ))}
          </Demo>
          <Demo title={t('tokens.borders')} className="grid grid-cols-3 gap-3">
            {LINES.map(([n, c]) => (
              <Swatch key={n} name={n} className={c} />
            ))}
          </Demo>
        </div>
        <Demo title={t('tokens.status')} className="grid grid-cols-4 gap-3 sm:grid-cols-8">
          {STATUS.map(([n, c]) => (
            <Swatch key={n} name={n} className={c} />
          ))}
        </Demo>
        <Demo title={t('tokens.severity')} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {SEVERITY_ORDER.map((s) => {
            const Icon = SEVERITY_META[s].icon;
            return (
              <div key={s} className={`flex items-center gap-3 rounded-lg border p-3 ${SEVERITY_META[s].bg} ${SEVERITY_META[s].border}`}>
                <span className={`grid size-8 place-items-center rounded-md bg-surface ${SEVERITY_META[s].text}`}>
                  <Icon className="size-4" strokeWidth={2.5} aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className={`text-[13px] font-semibold ${SEVERITY_META[s].text}`}>{ts(s)}</p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">sev-{s}</p>
                </div>
                <span aria-hidden className="ms-auto size-4 rounded" style={{ background: SEVERITY_META[s].chart }} />
              </div>
            );
          })}
        </Demo>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title={t('tokens.chart')} className="grid grid-cols-5 gap-3">
            {CHART.map((n) => (
              <div key={n}>
                <div className="h-12 rounded-lg" style={{ background: `var(--${n})` }} />
                <p className="mt-1.5 font-mono text-[11px] text-muted-foreground">{n}</p>
              </div>
            ))}
          </Demo>
          <Demo title={t('tokens.text')} className="grid gap-1.5">
            {TEXTS.map(([n, c]) => (
              <p key={n} className={`flex items-baseline justify-between gap-4 text-[13px] ${c}`}>
                {t('tokens.sample')} <span className="font-mono text-[11px]">{n}</span>
              </p>
            ))}
          </Demo>
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title={t('tokens.type')} className="grid gap-2">
            <p className="text-[22px] font-semibold leading-tight tracking-tight">Operations dashboard · 22/600</p>
            <p className="text-base font-semibold tracking-tight">Section heading · 16/600</p>
            <p className="text-[13px] font-semibold">Card title · 13/600</p>
            <p className="text-[13px] text-muted-foreground">Body — dense but calm. Tray out for 14 min at Counter 2. · 13/400</p>
            <p className="text-xs text-faint">Caption and meta · 12/400</p>
            <p className="eyebrow">Eyebrow label · 11/600</p>
            <p className="tabular font-mono text-xs text-muted-foreground">TN 37 CK 4521 · 12:47:45 IST · mono</p>
            <p lang="ta" className="text-[13px]">
              தமிழ் — கவுண்டர் 2-ல் தட்டு 14 நிமிடங்களாக வெளியே. நேரலை டாஷ்போர்டு · Noto Sans Tamil
            </p>
          </Demo>
          <div className="grid gap-6">
            <Demo title={t('tokens.radius')}>
              {[['sm', 'rounded-sm'], ['md', 'rounded-md'], ['lg', 'rounded-lg'], ['xl', 'rounded-xl'], ['full', 'rounded-full']].map(([n, c]) => (
                <div key={n} className="text-center">
                  <div className={`size-12 border border-border-strong bg-surface-2 ${c}`} />
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground">{n}</p>
                </div>
              ))}
            </Demo>
            <Demo title={t('tokens.elevation')} className="flex flex-wrap gap-5">
              {[['card', 'shadow-card'], ['raised', 'shadow-raised'], ['pop', 'shadow-pop']].map(([n, c]) => (
                <div key={n} className={`grid h-14 w-24 place-items-center rounded-lg border border-border bg-surface-2 font-mono text-[11px] text-muted-foreground ${c}`}>
                  {n}
                </div>
              ))}
            </Demo>
            <Demo title={t('tokens.motion')} className="flex flex-wrap gap-3">
              {[['fast · 120ms', 'duration-[120ms]'], ['base · 180ms', 'duration-[180ms]'], ['slow · 320ms', 'duration-[320ms]']].map(([n, c]) => (
                <button key={n} type="button" className={`group h-9 w-32 overflow-hidden rounded-md border border-border bg-surface-2 px-2 text-start font-mono text-[11px] text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring`}>
                  <span className={`inline-block transition-transform ease-out group-hover:translate-x-6 group-focus-visible:translate-x-6 ${c}`}>{n}</span>
                </button>
              ))}
            </Demo>
          </div>
        </div>
      </Section>

      <Section id="actions" title={t('sections.actions')}>
        <Demo title="Button · variants">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="gold">Gold</Button>
          <Button variant="destructive">Destructive</Button>
          <Button variant="destructive-outline">Destructive outline</Button>
          <Button variant="link">Link</Button>
        </Demo>
        <Demo title="Button · sizes, icons, states">
          <Button size="xs">
            <Plus aria-hidden />
            XS
          </Button>
          <Button size="sm">
            <Plus aria-hidden />
            Small
          </Button>
          <Button size="md">
            <Check aria-hidden />
            Medium
          </Button>
          <Button size="lg">
            <Download aria-hidden />
            Large
          </Button>
          <Button loading>Loading</Button>
          <Button disabled>Disabled</Button>
          <Button variant="secondary" disabled>
            Disabled
          </Button>
        </Demo>
        <Demo title="IconButton · Kbd">
          <IconButton label="Search" shortcut="/">
            <Search aria-hidden />
          </IconButton>
          <IconButton label="Filter" variant="outline">
            <Filter aria-hidden />
          </IconButton>
          <IconButton label="Settings" variant="secondary" size="sm">
            <Settings aria-hidden />
          </IconButton>
          <IconButton label="Delete" variant="destructive-outline" size="sm">
            <Trash2 aria-hidden />
          </IconButton>
          <IconButton label="Disabled" disabled>
            <Bell aria-hidden />
          </IconButton>
          <span className="flex items-center gap-1">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
            <Kbd>Esc</Kbd>
            <Kbd>J</Kbd>
            <Kbd>Space</Kbd>
          </span>
        </Demo>
      </Section>

      <Section id="forms" title={t('sections.forms')}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('forms.default')} hint={t('forms.hint')}>
            {(p) => <Input {...p} placeholder="Counter 2 overhead" />}
          </Field>
          <Field label={t('forms.withIcon')}>{(p) => <Input {...p} leading={<Search />} placeholder={t('forms.search')} />}</Field>
          <Field label={t('forms.invalid')} error={t('forms.error')}>
            {(p) => <Input {...p} defaultValue="10.8.0.999" />}
          </Field>
          <Field label={t('forms.disabled')}>{(p) => <Input {...p} disabled defaultValue="DVR XVR5108HS" />}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Textarea">{(p) => <Textarea {...p} placeholder={t('forms.note')} />}</Field>
          <div className="grid content-start gap-1.5">
            <Label htmlFor="sg-select">Select</Label>
            <Select
              id="sg-select"
              value={sel}
              onValueChange={setSel}
              options={[
                { value: 'all', label: 'All sites' },
                { value: 'tnagar', label: 'T. Nagar Showroom', icon: <MapPin aria-hidden /> },
                { value: 'mylapore', label: 'Mylapore Branch', icon: <MapPin aria-hidden /> },
                { value: 'closed', label: 'Hosur Hub', disabled: true },
              ]}
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label>Combobox</Label>
            <Combobox
              label="Camera"
              value={combo}
              onValueChange={setCombo}
              placeholder="Choose a camera"
              searchPlaceholder="Search cameras…"
              emptyText="No camera found"
              leading={<Cctv aria-hidden />}
              options={CAMS.map((c, i) => ({ value: `cam${i}`, label: c, description: SITES[i % SITES.length], icon: <Cctv aria-hidden /> }))}
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label>DateRangePicker</Label>
            <DateRangePicker label="Period" value={range} onChange={setRange} />
          </div>
        </div>
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <Demo title="Checkbox" className="grid gap-2.5">
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={checked} onCheckedChange={setChecked} /> {t('forms.tri')}
            </label>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox defaultChecked /> {t('forms.checked')}
            </label>
            <label className="flex items-center gap-2 text-[13px] text-faint">
              <Checkbox disabled /> {t('forms.disabled')}
            </label>
          </Demo>
          <Demo title="Radio" className="block">
            <RadioGroup value={radio} onValueChange={setRadio} aria-label="Channel">
              {['whatsapp', 'voice', 'push'].map((c) => (
                <label key={c} className="flex items-center gap-2 text-[13px] capitalize">
                  <Radio value={c} /> {c}
                </label>
              ))}
            </RadioGroup>
          </Demo>
          <Demo title="Switch" className="grid gap-2.5">
            <label className="flex items-center gap-2 text-[13px]">
              <Switch checked={sw} onCheckedChange={setSw} /> {t('forms.analysis')}
            </label>
            <label className="flex items-center gap-2 text-[13px] text-faint">
              <Switch disabled /> {t('forms.disabled')}
            </label>
          </Demo>
          <Demo title={`Slider · ${slider[0]}%`} className="block">
            <Slider value={slider} onValueChange={setSlider} max={100} step={5} thumbLabel="Minimum confidence" />
          </Demo>
        </div>
      </Section>

      <Section id="navigation" title={t('sections.navigation')}>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title="Tabs" className="block">
            <Tabs defaultValue="open">
              <TabsList>
                <TabsTrigger value="open" count={5}>
                  Open
                </TabsTrigger>
                <TabsTrigger value="ack">Acknowledged</TabsTrigger>
                <TabsTrigger value="all">All</TabsTrigger>
                <TabsTrigger value="off" disabled>
                  Disabled
                </TabsTrigger>
              </TabsList>
              <TabsContent value="open" className="text-[13px] text-muted-foreground">
                {t('nav.tabBody')}
              </TabsContent>
              <TabsContent value="ack" className="text-[13px] text-muted-foreground">
                {t('nav.tabBody')}
              </TabsContent>
              <TabsContent value="all" className="text-[13px] text-muted-foreground">
                {t('nav.tabBody')}
              </TabsContent>
            </Tabs>
          </Demo>
          <Demo title="SegmentedControl · Breadcrumbs">
            <SegmentedControl label="Range" value={seg} onValueChange={setSeg} options={[{ value: '24h', label: '24h' }, { value: '7d', label: '7d' }, { value: '30d', label: '30d' }]} />
            <LayoutSwitch value={wall} onChange={setWall} label="Layout" />
            <Breadcrumbs label="Breadcrumb" items={[{ label: 'Monitor' }, { label: 'Alerts', href: '/alerts' }, { label: 'Tray out for 14 min at Counter 2' }]} />
          </Demo>
        </div>
        <Demo title="Stepper" className="block">
          <Stepper label="Add DVR" current={2} steps={[{ id: 'a', label: 'Vendor' }, { id: 'b', label: 'Address' }, { id: 'c', label: 'Credentials' }, { id: 'd', label: 'Test stream' }, { id: 'e', label: 'Channels' }]} />
        </Demo>
      </Section>

      <Section id="feedback" title={t('sections.feedback')}>
        <Demo title="Badge">
          <Badge>Neutral</Badge>
          <Badge tone="brand">Brand</Badge>
          <Badge tone="gold">Gold</Badge>
          <Badge tone="success">Success</Badge>
          <Badge tone="warning">Warning</Badge>
          <Badge tone="danger">Danger</Badge>
          <Badge tone="info">Info</Badge>
          <Badge tone="outline">Outline</Badge>
          <Badge tone="brand" size="sm">
            Small
          </Badge>
        </Demo>
        <Demo title="SeverityBadge · VerificationBadge · AlertStatusBadge · StatusDot">
          {SEVERITY_ORDER.map((s) => (
            <SeverityBadge key={s} severity={s} />
          ))}
          {SEVERITY_ORDER.map((s) => (
            <SeverityBadge key={s} severity={s} iconOnly />
          ))}
          <VerificationBadge state="verified" score={0.86} size="md" />
          <VerificationBadge state="unverified" size="md" />
          <VerificationBadge state="pending" size="md" />
          {STATUSES.map((s) => (
            <AlertStatusBadge key={s} status={s} />
          ))}
          <span className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <StatusDot tone="online" pulse /> Live
            </span>
            <span className="flex items-center gap-1.5">
              <StatusDot tone="degraded" /> Degraded
            </span>
            <span className="flex items-center gap-1.5">
              <StatusDot tone="offline" /> Offline
            </span>
            <span className="flex items-center gap-1.5">
              <StatusDot tone="idle" /> Idle
            </span>
          </span>
        </Demo>
        <Demo title="Banner" className="grid overflow-hidden rounded-lg border border-border">
          <Banner kind="demo">{t('banners.demo')}</Banner>
          <Banner kind="emergency" action={<span className="underline underline-offset-2">{t('banners.manage')}</span>}>
            {t('banners.emergency')}
          </Banner>
          <Banner kind="readonly">{t('banners.readonly')}</Banner>
          <Banner kind="viewas" action={<Button size="xs" variant="outline">{t('banners.end')}</Button>}>
            {t('banners.viewas')}
          </Banner>
          <Banner kind="offline">{t('banners.offline')}</Banner>
          <Banner kind="info">{t('banners.info')}</Banner>
        </Demo>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title="Toast">
            <Button variant="secondary" size="sm" onClick={() => toast.success(t('toasts.success'), { action: { label: t('toasts.undo'), onClick: () => toast(t('toasts.undone')) } })}>
              Success + undo
            </Button>
            <Button variant="secondary" size="sm" onClick={() => toast.error(t('toasts.error'), { description: t('toasts.errorHint') })}>
              Error
            </Button>
            <Button variant="secondary" size="sm" onClick={() => toast.info(t('toasts.info'))}>
              Info
            </Button>
          </Demo>
          <Demo title="Progress · SegmentBar" className="grid gap-3">
            <Progress value={72} label="Upload" />
            <Progress value={38} label="Retention" tone="gold" />
            <Progress value={91} label="Storage" tone="danger" size="sm" />
            <SegmentBar segments={[{ key: 'a', value: 12, className: 'bg-success' }, { key: 'b', value: 2, className: 'bg-warning' }, { key: 'c', value: 1, className: 'bg-sev-high' }, { key: 'd', value: 1, className: 'bg-destructive' }]} />
          </Demo>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Card>
            <CardHeader title="Skeleton" />
            <CardContent className="grid gap-2 pt-2">
              <Skeleton className="h-8 w-28" />
              <SkeletonRows rows={2} />
            </CardContent>
          </Card>
          <Card>
            <EmptyState title={t('states.emptyTitle')} description={t('states.emptyHint')} action={<Button size="sm" variant="secondary">{t('states.emptyAction')}</Button>} compact />
          </Card>
          <Card>
            <ErrorState error={new ApiError({ title: 'server', status: 503 })} onRetry={() => toast.info(t('toasts.info'))} compact />
          </Card>
          <Card>
            <PermissionDenied compact />
          </Card>
        </div>
      </Section>

      <Section id="overlays" title={t('sections.overlays')}>
        <Demo title="Tooltip · Popover · DropdownMenu · ContextMenu">
          <Tooltip content="Acknowledge" shortcut="A">
            <Button variant="secondary" size="sm">
              Tooltip
            </Button>
          </Tooltip>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="secondary" size="sm">
                Popover
              </Button>
            </PopoverTrigger>
            <PopoverContent>
              <p className="font-medium">{t('overlays.popTitle')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('overlays.popBody')}</p>
            </PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="sm">
                Dropdown menu
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>Alert</DropdownMenuLabel>
              <DropdownMenuItem icon={<Check aria-hidden />} shortcut="A">
                Acknowledge
              </DropdownMenuItem>
              <DropdownMenuItem icon={<Share2 aria-hidden />}>Share</DropdownMenuItem>
              <DropdownMenuItem icon={<Copy aria-hidden />} disabled>
                Copy ID
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<Trash2 aria-hidden />} destructive>
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div tabIndex={0} className="grid h-8 place-items-center rounded-md border border-dashed border-border-strong px-3 text-xs text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring">
                {t('overlays.rightClick')}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuLabel>Camera</ContextMenuLabel>
              <ContextMenuItem icon={<Cctv aria-hidden />}>Open camera</ContextMenuItem>
              <ContextMenuItem icon={<UserRound aria-hidden />}>Assign</ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem icon={<Trash2 aria-hidden />} destructive>
                Remove from wall
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </Demo>
        <Demo title="Dialog · ConfirmDialog (typed) · Sheet · Drawer · CommandPalette">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="secondary" size="sm">
                Dialog
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader title={t('overlays.dialogTitle')} description={t('overlays.dialogBody')} />
              <Field label={t('forms.default')}>{(p) => <Input {...p} placeholder="Diwali rush hours" />}</Field>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="secondary">{t('overlays.cancel')}</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button>{t('overlays.save')}</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <ConfirmDialog
            trigger={
              <Button variant="destructive-outline" size="sm">
                Typed confirmation
              </Button>
            }
            title={t('overlays.confirmTitle')}
            description={t('overlays.confirmBody')}
            confirmLabel={t('overlays.confirmAction')}
            confirmText="LOCKDOWN"
            onConfirm={() => {
              toast.success(t('toasts.success'));
            }}
          />
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="secondary" size="sm">
                Sheet
              </Button>
            </SheetTrigger>
            <SheetContent title={t('overlays.sheetTitle')} description={t('overlays.sheetBody')}>
              <div className="grid gap-3 p-4 text-[13px] text-muted-foreground">
                <Skeleton className="aspect-video h-auto" />
                <p>{t('overlays.popBody')}</p>
              </div>
            </SheetContent>
          </Sheet>
          <Drawer trigger={<Button variant="secondary" size="sm">Drawer</Button>} title={t('overlays.sheetTitle')} description={t('overlays.sheetBody')}>
            <div className="grid gap-2 pb-2">
              <Button>{t('overlays.save')}</Button>
              <Button variant="secondary">{t('overlays.cancel')}</Button>
            </div>
          </Drawer>
          <Button variant="secondary" size="sm" onClick={() => setPalette(true)}>
            Command palette <Kbd>⌘K</Kbd>
          </Button>
          <CommandPalette
            open={palette}
            onOpenChange={setPalette}
            label="Command palette"
            placeholder="Search…"
            emptyText="No results"
            footer={{ navigate: 'navigate', select: 'select', close: 'close' }}
            groups={[
              { id: 'go', heading: 'Navigate', items: [{ id: 'd', label: 'Dashboard', icon: <Bell />, onSelect: () => {} }, { id: 'l', label: 'Live wall', icon: <Cctv />, onSelect: () => {} }] },
              { id: 'act', heading: 'Actions', items: [{ id: 't', label: 'Switch theme', icon: <Settings />, shortcut: 'T', onSelect: () => {} }] },
            ]}
          />
        </Demo>
      </Section>

      <Section id="data" title={t('sections.data')}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Open alerts" value={5} icon={<Bell />} emphasis="danger" spark={[2, 3, 2, 5, 4, 6, 5]} sparkTone="danger" hint="2 critical · 2 high" />
          <Stat label="Alerts · 7d" value={92} spark={[14, 12, 16, 11, 13, 15, 11]} delta={{ text: '−12%', direction: 'down', sentiment: 'good', basis: 'vs previous 7 days' }} />
          <Stat label="Median response" value={94} unit="s" spark={[120, 110, 98, 104, 96, 94]} sparkTone="gold" delta={{ text: '+8 s', direction: 'up', sentiment: 'bad', basis: 'vs previous 7 days' }} />
          <Stat label="Loading" value="" loading />
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          <Demo title="Card · Avatar" className="block">
            <Card>
              <CardHeader title="Card title" description="Optional description" icon={<Cctv />} actions={<Button size="xs" variant="ghost">Action</Button>} />
              <CardContent className="flex flex-wrap items-center gap-4 pt-2">
                <Avatar name="Lakshmi Narayanan" size="lg" />
                <Avatar name="Senthil M" />
                <Avatar name="Priya V" size="sm" />
                <Avatar name="Murali Kaveri" size="xs" />
                <AvatarStack names={['Lakshmi Narayanan', 'Senthil M', 'Priya V', 'Ravi Auditor', 'Meena K']} />
              </CardContent>
              <CardFooter>
                <span>Footer meta</span>
                <span>Updated just now</span>
              </CardFooter>
            </Card>
          </Demo>
          <Demo title="Timeline" className="block">
            <Timeline>
              <TimelineItem icon={<Bell />} tone="danger" title="Alert raised" meta="12:40">
                Tray out for 14 min at Counter 2
              </TimelineItem>
              <TimelineItem icon={<Check />} tone="brand" title="WhatsApp read by Lakshmi Narayanan" meta="12:41" />
              <TimelineItem icon={<Check />} tone="success" title="Acknowledged by Senthil M" meta="12:43" last>
                “Checked on CCTV, staff returned”
              </TimelineItem>
            </Timeline>
          </Demo>
        </div>
        <Demo title="Table primitives" className="block">
          <Card>
            <TableScroll>
              <Table aria-label="Cameras">
                <THead>
                  <tr>
                    <Th>Camera</Th>
                    <Th>Site</Th>
                    <Th>Status</Th>
                    <Th className="text-end">Bitrate</Th>
                  </tr>
                </THead>
                <TBody>
                  {TILES.slice(0, 4).map((c) => (
                    <Tr key={c.id}>
                      <Td className="font-medium">{c.name}</Td>
                      <Td className="text-muted-foreground">T. Nagar Showroom</Td>
                      <Td>
                        <span className="flex items-center gap-1.5">
                          <StatusDot tone={c.status === 'online' ? 'online' : c.status === 'degraded' ? 'degraded' : 'offline'} />
                          <span className="capitalize">{c.status}</span>
                        </span>
                      </Td>
                      <Td className="tabular text-end">{c.status === 'online' ? '512 kbps' : c.status === 'degraded' ? '128 kbps' : '—'}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableScroll>
          </Card>
        </Demo>
        <Demo title={t('grid.title')} className="block">
          <Card className="overflow-hidden" data-testid="styleguide-grid">
            <DataGrid
              data={ROWS}
              columns={columns}
              info={info}
              getRowId={(r) => r.id}
              label={t('grid.title')}
              urlKey="sg"
              defaultSort="age"
              pageSize={8}
              csvName="watchman-alerts"
              searchPlaceholder={t('grid.search')}
              facets={[
                { columnId: 'severity', label: t('grid.severity'), options: SEVERITY_ORDER.map((s) => ({ value: s, label: ts(s) })) },
                { columnId: 'status', label: t('grid.status'), options: STATUSES.map((s) => ({ value: s, label: s.replace('_', ' ') })) },
                { columnId: 'site', label: t('grid.site'), options: SITES.map((s) => ({ value: s, label: s })) },
              ]}
              bulkActions={(rows, clear) => (
                <>
                  <Button
                    size="xs"
                    onClick={() => {
                      toast.success(t('grid.acked', { count: rows.length }));
                      clear();
                    }}
                  >
                    <Check aria-hidden />
                    {t('grid.ack')}
                  </Button>
                  <Button size="xs" variant="secondary">
                    <Download aria-hidden />
                    {t('grid.export')}
                  </Button>
                </>
              )}
            />
          </Card>
        </Demo>
        <Demo title={t('grid.virtual')} className="block">
          <Card className="overflow-hidden">
            <DataGrid data={ROWS} columns={columns} info={info} getRowId={(r) => r.id} label={t('grid.virtual')} mode="virtual" height={260} defaultDensity="compact" />
          </Card>
        </Demo>
      </Section>

      <Section id="charts" title={t('sections.charts')} description={t('charts.hint')}>
        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="xl:col-span-2">
            <CardHeader title="StackedBarChart" actions={<ChartLegend series={[...series].reverse()} className="hidden md:flex" />} />
            <CardContent className="pt-2">
              <StackedBarChart data={bars} series={series} titleKey="title" label="Alerts by severity, last 14 days" totalLabel="Total" height={220} tickEvery={2} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title="DonutChart · Sparkline" />
            <CardContent className="grid gap-4 pt-2">
              <div className="flex items-center gap-4">
                <DonutChart size={112} label="Cameras by status" centerValue="88%" centerLabel="available" data={[{ key: 'on', label: 'Online', value: 13, color: 'var(--success)' }, { key: 'deg', label: 'Degraded', value: 1, color: 'var(--warning)' }, { key: 'tam', label: 'Tampered', value: 1, color: 'var(--sev-high)' }, { key: 'off', label: 'Offline', value: 1, color: 'var(--destructive)' }]} />
                <ChartLegend className="flex-col items-start gap-y-1.5" series={[{ key: 'on', label: 'Online', color: 'var(--success)', value: 13 }, { key: 'deg', label: 'Degraded', color: 'var(--warning)', value: 1 }, { key: 'tam', label: 'Tampered', color: 'var(--sev-high)', value: 1 }, { key: 'off', label: 'Offline', color: 'var(--destructive)', value: 1 }]} />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                {(['brand', 'gold', 'danger', 'warning', 'success', 'neutral'] as const).map((tone, i) => (
                  <Sparkline key={tone} tone={tone} data={[4, 6, 5, 8, 7 + i, 9, 6 + i, 11]} width={72} height={26} />
                ))}
              </div>
            </CardContent>
          </Card>
          <Card className="xl:col-span-2">
            <CardHeader title="AreaTrendChart" actions={<ChartLegend series={[{ key: 'today', label: 'Today', color: 'var(--chart-2)' }, { key: 'yesterday', label: 'Yesterday', color: 'var(--chart-axis)' }]} />} />
            <CardContent className="pt-2">
              <AreaTrendChart data={area} series={[{ key: 'today', label: 'Today', color: 'var(--chart-2)' }, { key: 'yesterday', label: 'Yesterday', color: 'var(--chart-axis)' }]} label="Hourly footfall" height={200} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('charts.states')} />
            <CardContent className="grid gap-3 pt-2">
              <StackedBarChart data={[]} series={series} label="Loading chart" height={84} loading />
              <StackedBarChart data={[{ label: 'a', critical: 0, high: 0, medium: 0, low: 0, info: 0 }]} series={series} label="Empty chart" height={84} emptyText={t('charts.empty')} />
            </CardContent>
          </Card>
        </div>
      </Section>

      <Section id="watchman" title={t('sections.watchman')} description={t('wm.hint')}>
        <div className="grid gap-4 xl:grid-cols-2">
          <Demo title="AlertCard" className="grid gap-2">
            {SAMPLE_ALERTS.map((a, i) => (
              <AlertCard key={a.id} alert={a} siteName="T. Nagar Showroom" cameraName={CAMS[i + 1]} cameraKind={i === 1 ? 'entrance' : 'counter_overhead'} onAction={() => toast.success(t('toasts.success'))} href="#watchman" />
            ))}
          </Demo>
          <Demo title="VideoPlayer" className="block">
            <VideoPlayer
              simulate={{ kind: 'counter_overhead', seed: 'styleguide', duration: 30, accent: 'var(--chart-high)' }}
              label="Demo clip"
              osd={{ title: 'CH03 Counter 2 overhead', subtitle: 'T. Nagar Showroom', clock: (s) => `12:40:${String(Math.floor(s)).padStart(2, '0')} IST` }}
              markers={[{ id: 'a', t: 5, label: 'Event start', severity: 'high' }, { id: 'b', t: 13, label: 'Alert raised', severity: 'low' }, { id: 'c', t: 17, label: 'WhatsApp delivered', severity: 'info' }]}
            />
          </Demo>
        </div>
        <Demo title="CameraTile" className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          <CameraTile camera={TILES[0]!} siteName="T. Nagar Showroom" simulate mode="live" />
          <CameraTile camera={TILES[1]!} siteName="T. Nagar Showroom" simulate alert={{ severity: 'critical', count: 1 }} />
          <CameraTile camera={TILES[2]!} siteName="Peelamedu Warehouse" simulate />
          <CameraTile camera={TILES[3]!} siteName="Mylapore Branch" simulate />
          <CameraTile camera={TILES[4]!} siteName="Mylapore Branch" simulate />
          <CameraTile camera={TILES[5]!} siteName="Peelamedu Warehouse" simulate alert={{ severity: 'high', count: 2 }} />
        </Demo>
        <Demo title="LiveWall" className="block">
          <div className="mb-2">
            <LayoutSwitch value={wall} onChange={setWall} label="Layout" />
          </div>
          <LiveWall cameras={TILES} layout={wall} onLayoutChange={setWall} order={order} onOrderChange={setOrder} siteName={() => 'Demo site'} simulate alerts={new Map([['sg-cam-2', { severity: 'critical' as Severity, count: 1 }]])} />
        </Demo>
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title="SeverityHeatmap" />
            <CardContent className="pt-2">
              <SeverityHeatmap points={heat} now={NOW} label="Alerts by hour and day" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title="EventTimelineStrip · SiteHealthList" />
            <CardContent className="pt-2">
              <EventTimelineStrip
                label="Events on this camera"
                from={NOW - 12 * 3_600_000}
                to={NOW}
                events={[
                  { id: '1', at: ago(690), severity: 'low', label: 'Phone use at counter' },
                  { id: '2', at: ago(520), severity: 'medium', label: 'Counter unattended' },
                  { id: '3', at: ago(300), severity: 'high', label: 'Tray out too long', active: true },
                  { id: '4', at: ago(240), severity: 'critical', label: 'Customer alone with tray' },
                  { id: '5', at: ago(40), severity: 'info', label: 'Safe opened' },
                ]}
              />
            </CardContent>
            <SiteHealthList
              className="border-t border-border-subtle"
              sites={[
                { id: 'a', name: 'T. Nagar Showroom', city: 'Chennai', online: 8, degraded: 0, offline: 0, tampered: 0, openAlerts: 4 },
                { id: 'b', name: 'Mylapore Branch', city: 'Chennai', online: 2, degraded: 0, offline: 1, tampered: 1, openAlerts: 1 },
                { id: 'c', name: 'Anna Nagar Showroom', city: 'Chennai', online: 3, degraded: 1, offline: 0, tampered: 0, openAlerts: 0 },
              ]}
            />
          </Card>
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader title={`EscalationProgress · ${t('wm.inProgress')}`} />
            <CardContent className="pt-3">
              <EscalationProgress
                open
                currentLevel={2}
                createdAt={ago(7)}
                nextEscalationAt={new Date(NOW + 150_000).toISOString()}
                levels={[
                  { level: 1, afterS: 0, channels: ['whatsapp'], targets: [{ id: 'u1', name: 'Lakshmi Narayanan' }, { id: 'u2', name: 'Senthil M' }] },
                  { level: 2, afterS: 120, channels: ['whatsapp', 'voice'], targets: [{ id: 'u3', name: 'Priya V' }] },
                  { level: 3, afterS: 300, channels: ['voice'], targets: [{ id: 'support', name: 'WatchMAN', support: true }] },
                ]}
                deliveries={[
                  { id: 1, recipientId: 'u1', channel: 'whatsapp', status: 'read', at: ago(6.9) },
                  { id: 2, recipientId: 'u2', channel: 'whatsapp', status: 'delivered', at: ago(6.9) },
                  { id: 3, recipientId: 'u3', channel: 'whatsapp', status: 'delivered', at: ago(4.9) },
                  { id: 4, recipientId: 'u3', channel: 'voice', status: 'failed', error: 'no_answer', at: ago(4.2) },
                ]}
                acks={[]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={`EscalationProgress · ${t('wm.resolved')}`} />
            <CardContent className="pt-3">
              <EscalationProgress
                open={false}
                currentLevel={1}
                createdAt={ago(60)}
                levels={[
                  { level: 1, afterS: 0, channels: ['whatsapp'], targets: [{ id: 'u1', name: 'Lakshmi Narayanan' }, { id: 'u2', name: 'Senthil M' }] },
                  { level: 2, afterS: 120, channels: ['whatsapp', 'voice'], targets: [{ id: 'u3', name: 'Priya V' }] },
                ]}
                deliveries={[
                  { id: 1, recipientId: 'u1', channel: 'whatsapp', status: 'read', at: ago(59.9) },
                  { id: 2, recipientId: 'u2', channel: 'whatsapp', status: 'read', at: ago(59.8) },
                ]}
                acks={[{ id: 'k1', name: 'Senthil M', action: 'ack', via: 'whatsapp', at: ago(58.5), note: 'Checked on CCTV, staff returned' }]}
              />
            </CardContent>
          </Card>
        </div>
      </Section>
      </ClientOnly>
    </div>
  );
}
