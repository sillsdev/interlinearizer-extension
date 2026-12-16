import { ListFilter } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger } from 'platform-bible-react';
import { formatReplacementString } from 'platform-bible-utils';
import { useState, type ReactNode } from 'react';

/** Props for {@link FilterPopover}. */
type FilterPopoverProps = Readonly<{
  /** What the filters are called, on the button while none is active and on the panel. */
  label: string;
  /** The button's label while filters are active, with a `{count}` placeholder. */
  activeLabel: string;
  /** How many filters are narrowing anything. */
  activeCount: number;
  /** Prefixes the test ids of the button and the panel. */
  testIdPrefix: string;
  /** The filter fields. */
  children: ReactNode;
}>;

/**
 * A list's filters, behind one button that names how many are active, so that a narrowed list does
 * not pass for a short one. The fields mount only while the panel is open, so each opening mounts
 * them fresh.
 */
export default function FilterPopover({
  label,
  activeLabel,
  activeCount,
  testIdPrefix,
  children,
}: FilterPopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Popover onOpenChange={setIsOpen} open={isOpen}>
      <PopoverTrigger asChild>
        <Button
          className="tw:shrink-0"
          data-testid={`${testIdPrefix}-button`}
          size="sm"
          variant="ghost"
        >
          <ListFilter className="tw:size-4" />
          {activeCount === 0 ? label : formatReplacementString(activeLabel, { count: activeCount })}
        </Button>
      </PopoverTrigger>

      {isOpen && (
        <PopoverContent
          align="end"
          aria-label={label}
          className="tw:flex tw:w-auto tw:min-w-56 tw:flex-col tw:gap-3"
          data-testid={`${testIdPrefix}-panel`}
        >
          {children}
        </PopoverContent>
      )}
    </Popover>
  );
}
