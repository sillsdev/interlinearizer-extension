import { ArrowUpDown } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from 'platform-bible-react';

/** Props for {@link SortSelect}. */
type SortSelectProps<K extends string> = Readonly<{
  /** The sort keys offered, in the order the menu lists them. */
  keys: readonly K[];
  /** The sort key the list is ordered by. */
  sort: K;
  /** Whether the list is in reverse of the order that `sort` sets. */
  reversed: boolean;
  /** Records a key picked from the menu, the current one included while the list is reversed. */
  onSortChange: (sort: K) => void;
  /** What a key is called in the menu and on the trigger. */
  labelOf: (key: K) => string;
  /** Whether the menu offers a key but refuses it; absent, every key can be picked. */
  isDisabled?: (key: K) => boolean;
  /** Names the control for assistive technology. */
  ariaLabel: string;
  /** The trigger's test id, and the prefix of each item's. */
  testId: string;
}>;

/** A menu of the keys a list can be sorted by. */
export default function SortSelect<K extends string>({
  keys,
  sort,
  reversed,
  onSortChange,
  labelOf,
  isDisabled,
  ariaLabel,
  testId,
}: SortSelectProps<K>) {
  return (
    <Select
      onValueChange={(value) => {
        const picked = keys.find((key) => key === value);
        /* v8 ignore next -- the select only ever reports back one of the keys it was given */
        if (picked !== undefined) onSortChange(picked);
      }}
      // Selects no option while reversed, so that picking the current key still reports a change.
      value={reversed ? '' : sort}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className="tw:min-w-0 tw:flex-1"
        data-testid={testId}
        size="sm"
      >
        <ArrowUpDown className="tw:size-4 tw:shrink-0 tw:opacity-60" />
        <SelectValue placeholder={labelOf(sort)} />
      </SelectTrigger>
      <SelectContent>
        {keys.map((key) => (
          <SelectItem
            data-testid={`${testId}-${key}`}
            disabled={isDisabled?.(key)}
            key={key}
            value={key}
          >
            {labelOf(key)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
