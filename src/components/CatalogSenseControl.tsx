import type { EntryRef, MultiString, SenseRef } from 'interlinearizer';
import type { SenseCandidate, SenseQuery } from 'interlinearizer/lexicon';
import { BookAlert, BookOpen, TextSearch } from 'lucide-react';
import {
  Button,
  Checkbox,
  DisabledActionTooltip,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  Spinner,
} from 'platform-bible-react';
import { formatReplacementString, type LanguageStrings } from 'platform-bible-utils';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  useEntrySenses,
  useLexiconSearch,
  useLinkedGloss,
  type LinkedGloss,
} from './LexiconSenses';
import LocalizedTooltip from './LocalizedTooltip';
import { ModalShell } from './modals/ModalShell';
import { multiStringTextByLanguage } from '../utils/multi-string';

/** Localized string keys a {@link CatalogSenseControl} renders. */
export const SENSE_CONTROL_STRING_KEYS = [
  '%interlinearizer_analysisCatalog_senseLinked%',
  '%interlinearizer_analysisCatalog_senseGloss%',
  '%interlinearizer_analysisCatalog_senseDiffers%',
  '%interlinearizer_analysisCatalog_noGloss%',
  '%interlinearizer_analysisCatalog_senseAddLink%',
  '%interlinearizer_analysisCatalog_senseChangeAction%',
  '%interlinearizer_analysisCatalog_senseNoOther%',
  '%interlinearizer_analysisCatalog_senseOtherEntryAction%',
  '%interlinearizer_analysisCatalog_senseAdoptGloss%',
  '%interlinearizer_analysisCatalog_senseUnlink%',
  '%interlinearizer_analysisCatalog_senseLexiconGloss%',
  '%interlinearizer_analysisCatalog_senseNoMatch%',
  '%interlinearizer_analysisCatalog_senseSearchFailed%',
  '%interlinearizer_analysisCatalog_senseListFailed%',
  '%interlinearizer_analysisCatalog_senseBack%',
  '%interlinearizer_analysisCatalog_senseCurrent%',
  '%interlinearizer_analysisCatalog_senseKeepPrompt%',
  '%interlinearizer_analysisCatalog_senseKeepGloss%',
  '%interlinearizer_analysisCatalog_senseRemoveGloss%',
  '%interlinearizer_analysisCatalog_senseCancel%',
  '%interlinearizer_analysisCatalog_senseQueryFormContains%',
  '%interlinearizer_analysisCatalog_senseQueryFormExact%',
  '%interlinearizer_analysisCatalog_senseQueryGlossContains%',
  '%interlinearizer_analysisCatalog_senseQueryGlossExact%',
  '%interlinearizer_analysisCatalog_senseRefine%',
  '%interlinearizer_analysisCatalog_senseRefineTitle%',
  '%interlinearizer_analysisCatalog_senseRefineText%',
  '%interlinearizer_analysisCatalog_senseRefineField%',
  '%interlinearizer_analysisCatalog_senseRefineForm%',
  '%interlinearizer_analysisCatalog_senseRefineGloss%',
  '%interlinearizer_analysisCatalog_senseRefineExact%',
  '%interlinearizer_analysisCatalog_senseRefineSubmit%',
] as const satisfies `%${string}%`[];

/** What the popover is showing. */
type View = 'menu' | 'entrySenses' | 'otherEntry' | 'confirmUnlink';

/** Fetches the senses to pick from, `undefined` meaning there are none. */
type FindCandidates = () => Promise<SenseCandidate[] | undefined>;

/** How fetching the candidates stands. */
type SearchOutcome =
  | { status: 'pending' }
  | { status: 'failed' }
  | { status: 'found'; candidates: readonly SenseCandidate[] };

/** The wording that says what a query matches, by the field it searches and whether it is exact. */
const QUERY_LABEL_KEYS = {
  form: {
    contains: '%interlinearizer_analysisCatalog_senseQueryFormContains%',
    exact: '%interlinearizer_analysisCatalog_senseQueryFormExact%',
  },
  gloss: {
    contains: '%interlinearizer_analysisCatalog_senseQueryGlossContains%',
    exact: '%interlinearizer_analysisCatalog_senseQueryGlossExact%',
  },
} as const satisfies Record<SenseQuery['field'], Record<'contains' | 'exact', string>>;

/** Says what `query` matches, so a search the user changed is not mistaken for the default one. */
function queryLabel(query: SenseQuery, localizedStrings: LanguageStrings): string {
  return formatReplacementString(
    localizedStrings[QUERY_LABEL_KEYS[query.field][query.exact ? 'exact' : 'contains']],
    { text: query.text, language: query.writingSystem ?? '' },
  );
}

/** What the control says about `link`: what the sense's gloss is, or that the link exists. */
function linkLabel(link: LinkedGloss, localizedStrings: LanguageStrings): string {
  if (link.differs)
    return formatReplacementString(
      localizedStrings['%interlinearizer_analysisCatalog_senseDiffers%'],
      { gloss: link.senseGloss },
    );
  if (link.fromLexicon) return localizedStrings['%interlinearizer_analysisCatalog_senseGloss%'];
  return localizedStrings['%interlinearizer_analysisCatalog_senseLinked%'];
}

/** The icon for a link, which flags a typed gloss that differs from the sense's. */
function linkIcon(link: LinkedGloss) {
  return link.differs ? BookAlert : BookOpen;
}

/**
 * Reads the text a {@link MultiString} holds, in `language` where it has any and otherwise in
 * whichever writing system does.
 */
function anyText(value: MultiString | undefined, language: string): string {
  return (
    multiStringTextByLanguage(value, language) ||
    Object.values(value ?? {}).find((text) => text.trim() !== '') ||
    ''
  );
}

function sameSense(a: SenseRef | undefined, b: SenseRef): boolean {
  return (
    a !== undefined &&
    a.authority === b.authority &&
    a.projectId === b.projectId &&
    a.senseId === b.senseId
  );
}

function sameEntry(a: EntryRef, b: EntryRef): boolean {
  return a.authority === b.authority && a.projectId === b.projectId && a.entryId === b.entryId;
}

/** `outcome` with the senses of `entry` left out, or `outcome` unchanged when `entry` is unknown. */
function withoutEntry(outcome: SearchOutcome, entry: EntryRef | undefined): SearchOutcome {
  if (outcome.status !== 'found' || !entry) return outcome;
  return {
    status: 'found',
    candidates: outcome.candidates.filter((candidate) => !sameEntry(candidate.entryRef, entry)),
  };
}

/**
 * Finds the entry of the sense that `senseRef` names, in whichever outcome lists that sense. Gives
 * `undefined` when no outcome lists it.
 */
function entryOf(
  senseRef: SenseRef | undefined,
  outcomes: readonly SearchOutcome[],
): EntryRef | undefined {
  return outcomes
    .flatMap((outcome) => (outcome.status === 'found' ? outcome.candidates : []))
    .find((candidate) => sameSense(senseRef, candidate.senseRef))?.entryRef;
}

/** A link that offers nothing to do, showing the link's state as a mark. */
function StaticMark({
  link,
  label,
  style,
  className,
}: Readonly<{ link: LinkedGloss; label: string; style?: CSSProperties; className?: string }>) {
  const Icon = linkIcon(link);
  return (
    <LocalizedTooltip label={label}>
      <span
        className={`tw:flex tw:shrink-0 tw:items-center tw:justify-center tw:text-foreground${className ? ` ${className}` : ''}`}
        data-differs={String(link.differs)}
        data-from-lexicon={String(link.fromLexicon)}
        data-testid="catalog-sense-link"
        style={style}
      >
        <Icon aria-hidden="true" className="tw:size-3" />
        <span className="tw:sr-only">{` ${label}`}</span>
      </span>
    </LocalizedTooltip>
  );
}

/** One sense to pick, from a search or an entry's senses. */
function CandidateButton({
  candidate,
  current,
  analysisLanguage,
  localizedStrings,
  onPick,
}: Readonly<{
  candidate: SenseCandidate;
  /** Whether the candidate is the sense the form links to already. */
  current: boolean;
  analysisLanguage: string;
  localizedStrings: LanguageStrings;
  onPick: () => void;
}>) {
  const gloss =
    anyText(candidate.gloss, analysisLanguage) ||
    localizedStrings['%interlinearizer_analysisCatalog_noGloss%'];
  const detail = [
    anyText(candidate.headword, analysisLanguage),
    candidate.senseLabel ?? '',
    anyText(candidate.definition, analysisLanguage),
  ].filter((part) => part !== '');
  return (
    <Button
      aria-current={current ? 'true' : undefined}
      className="tw:h-auto tw:flex-col tw:items-start tw:gap-0 tw:py-1 tw:text-start"
      data-testid="catalog-sense-candidate"
      variant="ghost"
      onClick={onPick}
    >
      <span className="tw:flex tw:items-baseline tw:gap-1.5">
        <span className="tw:font-medium">{gloss}</span>
        {current && (
          <span className="tw:text-xs tw:text-muted-foreground">
            {localizedStrings['%interlinearizer_analysisCatalog_senseCurrent%']}
          </span>
        )}
      </span>
      {detail.length > 0 && (
        <span className="tw:text-xs tw:font-normal tw:text-muted-foreground">
          {detail.join(' · ')}
        </span>
      )}
    </Button>
  );
}

/**
 * Fetches the senses to pick from through `find`. The outcome shows only an answer from the current
 * `find`, fetched since the last `retry`. Until such an answer arrives, the outcome reads pending.
 * Without `find`, the outcome stays pending.
 *
 * @returns The outcome, and `retry`, which fetches again.
 */
function useCandidates(find: FindCandidates | undefined): {
  outcome: SearchOutcome;
  retry: () => void;
} {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{
    find: FindCandidates;
    attempt: number;
    outcome: SearchOutcome;
  }>();

  useEffect(() => {
    if (!find) return undefined;
    let abandoned = false;
    (async () => {
      let outcome: SearchOutcome;
      try {
        outcome = { status: 'found', candidates: (await find()) ?? [] };
      } catch {
        outcome = { status: 'failed' };
      }
      if (!abandoned) setAnswer({ find, attempt, outcome });
    })();
    return () => {
      abandoned = true;
    };
  }, [find, attempt]);

  const current = find !== undefined && answer?.find === find && answer.attempt === attempt;
  return {
    outcome: current ? answer.outcome : { status: 'pending' },
    retry: () => setAttempt((previous) => previous + 1),
  };
}

/**
 * Lists the fetched senses to pick from. Given the `query` they were searched by, the view says
 * what it matches and offers to change it.
 */
function SearchView({
  outcome,
  failedText,
  query,
  senseRef,
  analysisLanguage,
  localizedStrings,
  onPick,
  onRefine,
  onBack,
}: Readonly<{
  outcome: SearchOutcome;
  /** What the view says when the fetch fails. */
  failedText: string;
  /** The search the senses were found by; omitted when they were listed rather than searched. */
  query?: SenseQuery;
  /** The sense the form links to now, which the list marks. */
  senseRef?: SenseRef;
  analysisLanguage: string;
  localizedStrings: LanguageStrings;
  onPick: (candidate: SenseCandidate) => void;
  /** Asks to change what the search matches. */
  onRefine?: () => void;
  /** Returns to the menu; without it, the view offers no way back. */
  onBack?: () => void;
}>) {
  let body: ReactNode;
  if (outcome.status === 'pending') body = <Spinner className="tw:size-4" />;
  else if (outcome.status === 'failed')
    body = (
      <p className="tw:text-sm" data-testid="catalog-sense-search-failed">
        {failedText}
      </p>
    );
  else if (outcome.candidates.length === 0)
    body = (
      <p className="tw:text-sm" data-testid="catalog-sense-no-match">
        {localizedStrings['%interlinearizer_analysisCatalog_senseNoMatch%']}
      </p>
    );
  else
    body = (
      <div
        className="tw:flex tw:min-h-0 tw:flex-col tw:gap-0.5 tw:overflow-y-auto"
        data-testid="catalog-sense-candidates"
      >
        {outcome.candidates.map((candidate) => (
          <CandidateButton
            analysisLanguage={analysisLanguage}
            candidate={candidate}
            current={sameSense(senseRef, candidate.senseRef)}
            key={`${candidate.senseRef.authority}/${candidate.senseRef.projectId ?? ''}/${candidate.senseRef.senseId}`}
            localizedStrings={localizedStrings}
            onPick={() => onPick(candidate)}
          />
        ))}
      </div>
    );

  const refineLabel = localizedStrings['%interlinearizer_analysisCatalog_senseRefine%'];
  return (
    <>
      {onBack && (
        <Button className="tw:justify-start" size="sm" variant="ghost" onClick={onBack}>
          {localizedStrings['%interlinearizer_analysisCatalog_senseBack%']}
        </Button>
      )}
      {query && (
        <div className="tw:flex tw:items-center tw:gap-1">
          <p
            className="tw:min-w-0 tw:flex-1 tw:break-words tw:text-xs tw:text-muted-foreground"
            data-testid="catalog-sense-query"
          >
            {queryLabel(query, localizedStrings)}
          </p>
          {onRefine && (
            <LocalizedTooltip label={refineLabel}>
              <Button
                aria-label={refineLabel}
                className="tw:shrink-0"
                data-testid="catalog-sense-refine"
                size="icon-xs"
                variant="ghost"
                onClick={onRefine}
              >
                <TextSearch aria-hidden="true" className="tw:size-3" />
              </Button>
            </LocalizedTooltip>
          )}
        </div>
      )}
      {body}
    </>
  );
}

/**
 * Asks what a sense search should match: which text, whether in an entry's form or in a sense's
 * gloss, and whether whole or in part. The dialog starts from `query`. Glosses are searched in
 * `analysisLanguage` alone.
 */
function SenseQueryDialog({
  query,
  analysisLanguage,
  localizedStrings,
  onSubmit,
  onClose,
}: Readonly<{
  query: SenseQuery;
  analysisLanguage: string;
  localizedStrings: LanguageStrings;
  onSubmit: (query: SenseQuery) => void;
  onClose: () => void;
}>) {
  const [text, setText] = useState(query.text);
  const [field, setField] = useState(query.field);
  const [exact, setExact] = useState(query.exact);
  const id = useId();
  const trimmed = text.trim();

  const submit = () => {
    if (trimmed === '') return;
    onSubmit({
      text: trimmed,
      field,
      exact,
      ...(field === 'gloss' && { writingSystem: analysisLanguage }),
    });
  };

  return (
    <ModalShell
      title={localizedStrings['%interlinearizer_analysisCatalog_senseRefineTitle%']}
      titleTestId="catalog-sense-refine-title"
      width="tw:w-80"
      onClose={onClose}
    >
      {/* No <form>: the WebView's sandbox blocks form submission before its submit event fires. */}
      <div className="tw:flex tw:flex-col tw:gap-3">
        <div className="tw:flex tw:flex-col tw:gap-1">
          <Label htmlFor={`${id}-text`}>
            {localizedStrings['%interlinearizer_analysisCatalog_senseRefineText%']}
          </Label>
          <Input
            id={`${id}-text`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // An input method's Enter confirms the text being composed; the query isn't done.
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              // Closing the dialog returns focus to its opener; the keypress would reopen it.
              e.preventDefault();
              submit();
            }}
          />
        </div>
        <RadioGroup
          aria-label={localizedStrings['%interlinearizer_analysisCatalog_senseRefineField%']}
          className="tw:flex tw:gap-4"
          value={field}
          onValueChange={(value) => setField(value === 'gloss' ? 'gloss' : 'form')}
        >
          <div className="tw:flex tw:items-center tw:gap-2 tw:text-sm">
            <RadioGroupItem id={`${id}-form`} value="form" />
            <Label htmlFor={`${id}-form`}>
              {localizedStrings['%interlinearizer_analysisCatalog_senseRefineForm%']}
            </Label>
          </div>
          <div className="tw:flex tw:items-center tw:gap-2 tw:text-sm">
            <RadioGroupItem id={`${id}-gloss`} value="gloss" />
            <Label htmlFor={`${id}-gloss`}>
              {formatReplacementString(
                localizedStrings['%interlinearizer_analysisCatalog_senseRefineGloss%'],
                { language: analysisLanguage },
              )}
            </Label>
          </div>
        </RadioGroup>
        <div className="tw:flex tw:items-center tw:gap-2 tw:text-sm">
          <Checkbox
            checked={exact}
            id={`${id}-exact`}
            onCheckedChange={(checked) => setExact(checked === true)}
          />
          <Label htmlFor={`${id}-exact`}>
            {localizedStrings['%interlinearizer_analysisCatalog_senseRefineExact%']}
          </Label>
        </div>
        <div className="tw:modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            {localizedStrings['%interlinearizer_analysisCatalog_senseCancel%']}
          </Button>
          <Button disabled={trimmed === ''} type="button" onClick={submit}>
            {localizedStrings['%interlinearizer_analysisCatalog_senseRefineSubmit%']}
          </Button>
        </div>
      </div>
    </ModalShell>
  );
}

/**
 * The contents of the control's popover: the actions on the link, the senses to pick from, or the
 * question of what to keep on unlinking.
 *
 * The candidates are fetched as the popover opens. The change of sense is disabled when the linked
 * sense's entry has no other sense. The senses of other entries are searched for each time their
 * list is opened. That list leaves out the linked sense's entry.
 *
 * Both searches, for an unlinked form and for another entry, run `query` and offer to change it.
 */
function PopoverBody({
  find,
  findOther,
  query,
  senseRef,
  link,
  canPick,
  canUnlink,
  canAdopt,
  analysisLanguage,
  localizedStrings,
  onLink,
  onUnlink,
  onAdopt,
  onRefine,
  onMenu,
  onClose,
}: Readonly<{
  /** Fetches the senses to link to, or to change the link to. */
  find: FindCandidates | undefined;
  /** Searches by `query` for a sense of any entry to replace the link with. */
  findOther: FindCandidates | undefined;
  /** What the searches look for. */
  query: SenseQuery;
  senseRef?: SenseRef;
  link: LinkedGloss;
  /** Whether the action that links, or changes the link, is offered. */
  canPick: boolean;
  canUnlink: boolean;
  canAdopt: boolean;
  analysisLanguage: string;
  localizedStrings: LanguageStrings;
  onLink: (candidate: SenseCandidate) => void;
  onUnlink: (keepGloss?: string) => void;
  onAdopt: (senseGloss: string) => void;
  /** Asks to change what the searches look for. */
  onRefine: () => void;
  /** Called on returning to the menu. */
  onMenu: () => void;
  onClose: () => void;
}>) {
  const [view, setView] = useState<View>('menu');
  const showMenu = () => {
    setView('menu');
    onMenu();
  };
  const { outcome, retry } = useCandidates(find);
  const other = useCandidates(view === 'otherEntry' ? findOther : undefined);

  const linked = senseRef !== undefined;
  const noOther =
    linked &&
    outcome.status === 'found' &&
    outcome.candidates.every((candidate) => sameSense(senseRef, candidate.senseRef));

  let content: ReactNode;
  if ((view === 'entrySenses' || !linked) && canPick)
    content = (
      <SearchView
        analysisLanguage={analysisLanguage}
        failedText={
          localizedStrings[
            linked
              ? '%interlinearizer_analysisCatalog_senseListFailed%'
              : '%interlinearizer_analysisCatalog_senseSearchFailed%'
          ]
        }
        localizedStrings={localizedStrings}
        outcome={outcome}
        query={linked ? undefined : query}
        senseRef={senseRef}
        onBack={linked ? showMenu : undefined}
        onPick={(candidate) => {
          onLink(candidate);
          onClose();
        }}
        onRefine={linked ? undefined : onRefine}
      />
    );
  else if (view === 'otherEntry')
    content = (
      <SearchView
        analysisLanguage={analysisLanguage}
        failedText={localizedStrings['%interlinearizer_analysisCatalog_senseSearchFailed%']}
        localizedStrings={localizedStrings}
        outcome={withoutEntry(other.outcome, entryOf(senseRef, [outcome, other.outcome]))}
        query={query}
        onBack={showMenu}
        onPick={(candidate) => {
          onLink(candidate);
          onClose();
        }}
        onRefine={onRefine}
      />
    );
  else if (view === 'confirmUnlink')
    content = (
      <>
        <p className="tw:text-sm" data-testid="catalog-sense-keep-prompt">
          {formatReplacementString(
            localizedStrings['%interlinearizer_analysisCatalog_senseKeepPrompt%'],
            { gloss: link.senseGloss },
          )}
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onUnlink(link.senseGloss);
            onClose();
          }}
        >
          {localizedStrings['%interlinearizer_analysisCatalog_senseKeepGloss%']}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onUnlink();
            onClose();
          }}
        >
          {localizedStrings['%interlinearizer_analysisCatalog_senseRemoveGloss%']}
        </Button>
        <Button size="sm" variant="ghost" onClick={showMenu}>
          {localizedStrings['%interlinearizer_analysisCatalog_senseCancel%']}
        </Button>
      </>
    );
  else
    content = (
      <>
        {linked && link.senseGloss !== '' && (
          <p className="tw:text-sm" data-testid="catalog-sense-menu-gloss">
            {formatReplacementString(
              localizedStrings['%interlinearizer_analysisCatalog_senseLexiconGloss%'],
              { gloss: link.senseGloss },
            )}
          </p>
        )}
        {canPick && (
          <DisabledActionTooltip
            className="tw:flex tw:flex-col"
            disabled={noOther}
            tooltipText={localizedStrings['%interlinearizer_analysisCatalog_senseNoOther%']}
          >
            <Button
              className="tw:justify-start"
              disabled={noOther}
              size="sm"
              variant="ghost"
              onClick={() => {
                if (outcome.status === 'failed') retry();
                setView('entrySenses');
              }}
            >
              {localizedStrings['%interlinearizer_analysisCatalog_senseChangeAction%']}
            </Button>
          </DisabledActionTooltip>
        )}
        {findOther && (
          <Button
            className="tw:justify-start"
            size="sm"
            variant="ghost"
            onClick={() => {
              other.retry();
              setView('otherEntry');
            }}
          >
            {localizedStrings['%interlinearizer_analysisCatalog_senseOtherEntryAction%']}
          </Button>
        )}
        {canAdopt && (
          <Button
            className="tw:justify-start"
            size="sm"
            variant="ghost"
            onClick={() => {
              onAdopt(link.senseGloss);
              onClose();
            }}
          >
            {localizedStrings['%interlinearizer_analysisCatalog_senseAdoptGloss%']}
          </Button>
        )}
        {canUnlink && (
          <Button
            className="tw:justify-start"
            size="sm"
            variant="ghost"
            onClick={() => {
              if (link.fromLexicon) {
                setView('confirmUnlink');
                return;
              }
              onUnlink();
              onClose();
            }}
          >
            {localizedStrings['%interlinearizer_analysisCatalog_senseUnlink%']}
          </Button>
        )}
      </>
    );

  return content;
}

/**
 * The control for the lexicon link of one analysis or morpheme, set beside its form. Its icon shows
 * whether the form is linked. On a linked form, the icon opens actions that change or drop the
 * link, and that adopt the sense's gloss as the typed gloss. On an unlinked form, the icon opens
 * the sense search at once, because linking is the only action. Where there is nothing to do, a
 * linked form shows only the mark, and an unlinked one shows nothing.
 *
 * An unlinked form links to a sense that a search turns up, so a form with no text cannot be
 * linked. A linked form can change to another sense of the linked sense's entry. It can also change
 * to a sense of another entry that a search turns up. Either way the link is replaced in one edit,
 * so the analysis never passes through its unlinked state.
 *
 * A search first looks for entries whose form is exactly `form`. The user can then change the text,
 * search glosses instead, or search for forms that contain the text. The search goes back to `form`
 * when the popover closes or returns to its menu.
 */
export default function CatalogSenseControl({
  form,
  gloss,
  senseRef,
  analysisLanguage,
  readOnly,
  onLink,
  onUnlink,
  onAdopt,
  localizedStrings,
  style,
  className,
}: Readonly<{
  /** The word or morpheme form the control sits beside; '' is never linkable. */
  form: string;
  /** The typed gloss in `analysisLanguage`, '' when there is none. */
  gloss: string;
  senseRef?: SenseRef;
  /** BCP 47 tag the glosses are compared and shown in. */
  analysisLanguage: string;
  readOnly: boolean;
  /** Links the form to the picked candidate, replacing any link. */
  onLink: (candidate: SenseCandidate) => void;
  /** Drops the link; `keepGloss` is the sense gloss to keep as the typed gloss. */
  onUnlink: (keepGloss?: string) => void;
  /** Writes the sense's gloss as the typed gloss. */
  onAdopt: (senseGloss: string) => void;
  /** Resolved localizations covering at least {@link SENSE_CONTROL_STRING_KEYS}. */
  localizedStrings: LanguageStrings;
  /** Inline style for the control's element, such as its grid placement. */
  style?: CSSProperties;
  className?: string;
}>): ReactElement | undefined {
  const link = useLinkedGloss(gloss, senseRef, analysisLanguage);
  const search = useLexiconSearch();
  const listEntrySenses = useEntrySenses();
  const [open, setOpen] = useState(false);
  const [editedQuery, setEditedQuery] = useState<SenseQuery>();
  const [refining, setRefining] = useState(false);
  const formQuery = useMemo<SenseQuery>(() => ({ text: form, field: 'form', exact: true }), [form]);
  const query = editedQuery ?? formQuery;
  // eslint-disable-next-line no-null/no-null
  const menuRef = useRef<HTMLDivElement>(null);

  const linked = senseRef !== undefined;
  const canSearch = !readOnly && search !== undefined && form !== '';
  const canLink = canSearch && !linked;
  const canChange = !readOnly && link.senseFound;
  const canUnlink = !readOnly && linked && link.lexiconAnswered;
  const canAdopt =
    !readOnly && linked && link.senseGloss !== '' && (link.fromLexicon || link.differs);

  const findByQuery = useMemo(
    () => (canSearch && search ? () => search(query) : undefined),
    [canSearch, search, query],
  );
  const findToChange = useMemo(
    () => (canChange && senseRef ? () => listEntrySenses(senseRef) : undefined),
    [canChange, senseRef, listEntrySenses],
  );

  if (!linked && !canLink) return undefined;

  const label = linked
    ? linkLabel(link, localizedStrings)
    : localizedStrings['%interlinearizer_analysisCatalog_senseAddLink%'];
  if (!canLink && !canChange && !canUnlink && !canAdopt)
    return <StaticMark className={className} label={label} link={link} style={style} />;

  const Icon = linked ? linkIcon(link) : BookOpen;
  const resetQuery = () => {
    setEditedQuery(undefined);
    setRefining(false);
  };
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) resetQuery();
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <LocalizedTooltip label={label}>
        <PopoverTrigger asChild>
          <Button
            aria-label={label}
            className={`tw:shrink-0 tw:justify-self-center ${linked ? 'tw:text-foreground' : 'tw:text-muted-foreground/50'}${className ? ` ${className}` : ''}`}
            data-testid="catalog-sense-control"
            size="icon-xs"
            style={style}
            variant="ghost"
          >
            <Icon aria-hidden="true" className="tw:size-3" />
          </Button>
        </PopoverTrigger>
      </LocalizedTooltip>
      {open && (
        <PopoverContent
          align="start"
          className="tw:flex tw:max-h-(--radix-popover-content-available-height) tw:w-72 tw:flex-col tw:p-2"
          data-testid="catalog-sense-popover"
          // Platform.Bible paints popovers above dialogs, so the popover would cover the search
          // dialog. It is hidden rather than closed, keeping it mounted to show what the dialog's
          // search finds.
          style={refining ? { visibility: 'hidden' } : undefined}
          // The search dialog lies outside the popover, so focus leaves the popover when the dialog
          // opens. The popover stays open regardless.
          onInteractOutside={(event) => {
            if (refining) event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            // Opening focuses the menu rather than its first action. A disabled action's
            // explanation shows on focus, and would otherwise cover the menu whenever that action
            // is disabled.
            event.preventDefault();
            menuRef.current?.focus();
          }}
        >
          <div
            className="tw:flex tw:min-h-0 tw:flex-col tw:gap-1 tw:outline-none"
            data-testid="catalog-sense-menu"
            ref={menuRef}
            tabIndex={-1}
          >
            <PopoverBody
              analysisLanguage={analysisLanguage}
              canAdopt={canAdopt}
              canPick={canLink || canChange}
              canUnlink={canUnlink}
              find={linked ? findToChange : findByQuery}
              findOther={canChange ? findByQuery : undefined}
              link={link}
              localizedStrings={localizedStrings}
              query={query}
              senseRef={senseRef}
              onAdopt={onAdopt}
              onClose={() => handleOpenChange(false)}
              onLink={onLink}
              onMenu={resetQuery}
              onRefine={() => setRefining(true)}
              onUnlink={onUnlink}
            />
          </div>
        </PopoverContent>
      )}
      {open && refining && (
        <SenseQueryDialog
          analysisLanguage={analysisLanguage}
          localizedStrings={localizedStrings}
          query={query}
          onClose={() => setRefining(false)}
          onSubmit={(next) => {
            setEditedQuery(next);
            setRefining(false);
          }}
        />
      )}
    </Popover>
  );
}
