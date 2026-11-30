import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Slider } from '@astryxdesign/core/Slider';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { DAYS, DEFAULT_INPUT, FORMATS, LIMITS, TRACKS, type Experience, type Format, type Goal, type PickerInput } from './core';
import { VENUE_CHOICES, dayLabel } from './labels';
import { iconEl } from './ui/icons';

/** Tracks offered as chips (the server accepts any of the catalog tracks, at most 6). */
const TRACK_CHOICES = ['AIM', 'SEC', 'DAT', 'ANT', 'COP', 'SVS', 'CMP', 'STG', 'NET', 'CON', 'MAM', 'DVT', 'ARC', 'API', 'HMC', 'OPN'];
const MAX_TRACKS = 6;

const EXPERIENCE: { id: Experience; ja: string }[] = [
  { id: 'saa', ja: 'SAA 取得レベル' },
  { id: 'pro', ja: '実務経験が豊富' },
  { id: 'expert', ja: 'エキスパート' },
];
export const GOALS: { id: Goal; ja: string }[] = [
  { id: 'basics', ja: '基礎' },
  { id: 'handson', ja: '手を動かす' },
  { id: 'latest', ja: '最新情報' },
  { id: 'deep', ja: '深く学ぶ' },
];
export const ROLES = [
  { id: '', ja: '指定しない' },
  { id: 'application developer', ja: 'アプリ開発' },
  { id: 'infrastructure operations SRE', ja: 'インフラ・運用' },
  { id: 'data engineer machine learning', ja: 'データ・ML' },
  { id: 'security engineer', ja: 'セキュリティ' },
  { id: 'architect', ja: 'アーキテクト' },
];
export const YEARS = [
  { id: '', ja: '指定しない' },
  { id: 'under 1 year', ja: '1年未満' },
  { id: '1 to 3 years', ja: '1から3年' },
  { id: 'over 3 years', ja: '3年以上' },
];
export const CERTS = [
  { id: 'Associate certified', ja: 'Associate (SAA, DVA, SOA)' },
  { id: 'Professional certified', ja: 'Professional (SAP, DOP)' },
  { id: 'Specialty certified', ja: 'Specialty (SCS, ANS, MLS)' },
];
export const SERVICES = ['Lambda', 'ECS', 'EKS', 'S3', 'RDS', 'DynamoDB', 'CloudFormation', 'Bedrock', 'SageMaker', 'IAM'];
const HOURS = Array.from({ length: 15 }, (_, i) => `${String(i + 7).padStart(2, '0')}:00`);

export interface FormState {
  experience: Experience;
  goal: Goal;
  tracks: string[];
  keywords: string;
  formats: Format[];
  days: string[];
  timeFrom: string;
  timeTo: string;
  venues: string[];
  avoid: string;
  englishAnxiety: boolean;
  perDay: number;
  role: string;
  years: string;
  certs: string[];
  services: string[];
}

export const INITIAL: FormState = {
  experience: DEFAULT_INPUT.experience,
  goal: DEFAULT_INPUT.goal,
  tracks: [],
  keywords: '',
  formats: [],
  days: [...DEFAULT_INPUT.days],
  timeFrom: DEFAULT_INPUT.timeFrom,
  timeTo: DEFAULT_INPUT.timeTo,
  venues: [],
  avoid: '',
  englishAnxiety: true,
  perDay: DEFAULT_INPUT.perDay,
  role: '',
  years: '',
  certs: [],
  services: [],
};

/** Free text sent as `keywords`: the typed words plus the optional profile fields, within the server limit. */
export function composeKeywords(s: FormState): string {
  const extra = [s.role, s.years && `experience ${s.years}`, ...s.certs, ...s.services.map((x) => x)].filter(Boolean).join(' ');
  return [s.keywords.trim(), extra].filter(Boolean).join(' ');
}
export const keywordsLength = (s: FormState) => [...composeKeywords(s)].length;

export function toInput(s: FormState): PickerInput {
  return {
    experience: s.experience,
    goal: s.goal,
    tracks: s.tracks,
    keywords: [...composeKeywords(s)].slice(0, LIMITS.keywords).join(''),
    formats: s.formats,
    days: s.days,
    timeFrom: s.timeFrom,
    timeTo: s.timeTo,
    venues: s.venues,
    avoid: s.avoid,
    englishAnxiety: s.englishAnxiety,
    perDay: s.perDay,
  };
}

export function formProblem(s: FormState): string | null {
  if (!s.days.length) return '参加する日を 1 日以上選んでください。';
  if (s.timeFrom >= s.timeTo) return '開始時刻は終了時刻より前にしてください。';
  return null;
}

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

function Counter({ n, max }: { n: number; max: number }) {
  return (
    <Text type="supporting" color={n > max ? 'accent' : 'secondary'}>
      {n} / {max} 文字
    </Text>
  );
}

function Chips<T extends string>({ legend, items, value, onToggle, limit }: { legend: string; items: { id: T; ja: string }[]; value: T[]; onToggle: (id: T) => void; limit?: number }) {
  return (
    <fieldset className="chips">
      <legend>
        <Text type="label">{legend}</Text>
        {limit ? (
          <Text type="supporting">
            {' '}
            (最大 {limit} 件)
          </Text>
        ) : null}
      </legend>
      <Stack direction="horizontal" gap={1} wrap="wrap">
        {items.map((it) => (
          <ToggleButton
            key={it.id}
            label={it.ja}
            size="sm"
            isPressed={value.includes(it.id)}
            isDisabled={!!limit && !value.includes(it.id) && value.length >= limit}
            onPressedChange={() => onToggle(it.id)}
            data-testid={`chip-${it.id}`}
          />
        ))}
      </Stack>
    </fieldset>
  );
}

interface Props {
  value: FormState;
  onChange: (s: FormState) => void;
  onSubmit: () => void;
  isLoading: boolean;
}

export function Form({ value: s, onChange, onSubmit, isLoading }: Props) {
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => onChange({ ...s, [k]: v });
  const problem = formProblem(s);
  const kwLen = keywordsLength(s);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !isLoading) onSubmit();
      }}
      aria-label="おすすめ条件"
    >
      <Stack gap={4}>
        <Stack gap={1}>
          <Text type="label">あなたのレベル</Text>
          <SegmentedControl label="あなたのレベル" layout="fill" value={s.experience} onChange={(v) => set('experience', v as Experience)}>
            {EXPERIENCE.map((x) => (
              <SegmentedControlItem key={x.id} value={x.id} label={x.ja} />
            ))}
          </SegmentedControl>
        </Stack>

        <Stack gap={1}>
          <Text type="label">参加の目的</Text>
          <SegmentedControl label="参加の目的" layout="fill" value={s.goal} onChange={(v) => set('goal', v as Goal)}>
            {GOALS.map((x) => (
              <SegmentedControlItem key={x.id} value={x.id} label={x.ja} />
            ))}
          </SegmentedControl>
        </Stack>

        <Chips legend="興味のある分野" limit={MAX_TRACKS} items={TRACK_CHOICES.map((id) => ({ id, ja: TRACKS[id].ja }))} value={s.tracks} onToggle={(id) => set('tracks', toggle(s.tracks, id))} />

        <Stack gap={1}>
          <TextArea
            label="知りたいこと (自由入力)"
            description="例: Bedrock で社内文書検索、IAM の設計、コスト削減"
            rows={2}
            containerClassName="grow"
            controlStyle={{ height: 'auto' }}
            value={s.keywords}
            onChange={(v) => set('keywords', [...v].slice(0, LIMITS.keywords).join(''))}
            data-testid="in-keywords"
          />
          <Counter n={kwLen} max={LIMITS.keywords} />
        </Stack>

        <Chips legend="参加する日 (ラスベガス時間)" items={DAYS.map((d) => ({ id: d, ja: dayLabel(d) }))} value={s.days} onToggle={(id) => set('days', toggle(s.days, id).toSorted())} />

        <Switch label="英語に自信がない (手を動かす形式と質問しやすい形式を優先)" value={s.englishAnxiety} onChange={(v) => set('englishAnxiety', v)} data-testid="in-english" />

        <Collapsible defaultIsOpen={false} trigger={<Text type="label">詳細な条件 (任意)</Text>}>
          <Stack gap={4} paddingBlockStart={3}>
            <Chips legend="希望の形式" items={FORMATS.map((f) => ({ id: f.id, ja: f.ja }))} value={s.formats} onToggle={(id) => set('formats', toggle(s.formats, id))} />
            <Stack direction="horizontal" gap={2}>
              <Selector label="開始時刻" value={s.timeFrom} onChange={(v) => v && set('timeFrom', v)} options={HOURS.slice(0, -1)} />
              <Selector label="終了時刻" value={s.timeTo} onChange={(v) => v && set('timeTo', v)} options={HOURS.slice(1)} />
            </Stack>
            <Chips legend="希望の会場" items={VENUE_CHOICES} value={s.venues} onToggle={(id) => set('venues', toggle(s.venues, id))} />
            <Slider label="1 日あたりの件数" min={LIMITS.perDayMin} max={LIMITS.perDayMax} step={1} value={s.perDay} valueDisplay="text" onChange={(v: number | [number, number]) => set('perDay', Array.isArray(v) ? v[0] : v)} />
            <Stack gap={1}>
              <TextInput label="避けたいもの" description="例: sponsored, 入門" value={s.avoid} onChange={(v) => set('avoid', [...v].slice(0, LIMITS.avoid).join(''))} data-testid="in-avoid" />
              <Counter n={[...s.avoid].length} max={LIMITS.avoid} />
            </Stack>
          </Stack>
        </Collapsible>

        <Collapsible defaultIsOpen={false} trigger={<Text type="label">あなたについて (任意)</Text>}>
          <Stack gap={4} paddingBlockStart={3}>
            <Text type="supporting">ここで選んだ内容は「知りたいこと」と同じ 200 文字の枠に英語の短い語として加わります。</Text>
            <Stack direction="horizontal" gap={2}>
              <Selector label="職種" value={s.role} onChange={(v) => set('role', v ?? '')} options={ROLES.map((r) => ({ value: r.id, label: r.ja }))} />
              <Selector label="AWS の経験年数" value={s.years} onChange={(v) => set('years', v ?? '')} options={YEARS.map((r) => ({ value: r.id, label: r.ja }))} />
            </Stack>
            <Chips legend="持っている AWS 認定" items={CERTS.map((c) => ({ id: c.id, ja: c.ja }))} value={s.certs} onToggle={(id) => set('certs', toggle(s.certs, id))} />
            <Chips legend="普段使っているサービス" items={SERVICES.map((x) => ({ id: x, ja: x }))} value={s.services} onToggle={(id) => set('services', toggle(s.services, id))} />
          </Stack>
        </Collapsible>

        {problem ? (
          <Text type="supporting" color="accent" role="alert">
            {problem}
          </Text>
        ) : null}
        <Button type="submit" variant="primary" size="lg" width="100%" label="おすすめを作る" icon={iconEl('sparkles')} isLoading={isLoading} isDisabled={!!problem} data-testid="submit" />
      </Stack>
    </form>
  );
}

