/**
 * Select — custom styled dropdown replacement for native <select>.
 * - Click trigger to open/close
 * - Click outside to close
 * - Arrow keys to navigate, Enter to select, Escape to close
 * - Keyboard accessible with ARIA roles
 * - Auto-flips upward if near bottom of viewport
 */
import { createPortal } from 'react-dom';
import { useClickOutside } from '@/hooks/useClickOutside';
import { listContainer } from '@/lib/listContainer';
import { placeMenu } from '@/lib/menuPlacement';
import { useId, useLayoutEffect, useState, useRef, useEffect, useCallback, useMemo } from 'react';
import styles from '@/styles/modules/Select.module.css';

export interface SelectOption {
  value: string;
  label: string;
  /** A tree's level (0 = top): the row is set in by it, and the chosen row carries a ✓. */
  depth?: number;
  /** What it sits under ("AASC"): leads the closed control, and its accessible name. */
  parentLabel?: string;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
  ariaLabel?: string;
  /** In a modal dialog: draw the list inside it, not in <body> (lib/listContainer.ts). */
  inDialog?: boolean;
}

export default function Select({
  value,
  onChange,
  options,
  placeholder,
  className,
  style,
  title,
  ariaLabel,
  inDialog = false,
}: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const listId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Selected option label
  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);
  const selectedLabel = selected?.label ?? '';

  const refs = useMemo(() => [wrapperRef, listRef], []);
  const close = useCallback(() => setIsOpen(false), []);
  useClickOutside(refs, close, isOpen);

  useLayoutEffect(() => {
    const list = listRef.current;
    const trigger = triggerRef.current;
    if (!isOpen || !list || !trigger) return;
    list.toggleAttribute('data-over-selection', !!trigger.closest('[data-selection-popup]'));
    const place = (event?: Event) => {
      if (event?.target instanceof Node && list.contains(event.target)) return;
      const rect = trigger.getBoundingClientRect();
      list.style.setProperty('--trigger-width', rect.width + 'px');
      const position = placeMenu(
        rect,
        {
          width: list.offsetWidth,
          height: Math.min(240, list.scrollHeight + 2),
        },
        { width: window.innerWidth, height: window.innerHeight },
      );
      list.style.setProperty('--menu-left', position.left + 'px');
      list.style.setProperty('--menu-top', position.top + 'px');
      list.style.setProperty('--menu-room', position.maxHeight + 'px');
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [isOpen, options]);

  const openList = useCallback(() => {
    setHighlightedIndex(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    setContainer(inDialog ? listContainer(triggerRef.current) : document.body);
    setIsOpen(true);
  }, [inDialog, options, value]);

  // Scroll highlighted item into view (within dropdown only, not ancestors)
  useEffect(() => {
    if (highlightedIndex >= 0 && listRef.current) {
      const el = listRef.current.children[highlightedIndex] as HTMLElement | undefined;
      if (el) {
        const list = listRef.current;
        const elTop = el.offsetTop;
        const elBottom = elTop + el.offsetHeight;
        if (elTop < list.scrollTop) {
          list.scrollTop = elTop;
        } else if (elBottom > list.scrollTop + list.clientHeight) {
          list.scrollTop = elBottom - list.clientHeight;
        }
      }
    }
  }, [highlightedIndex, isOpen]);

  const handleSelect = useCallback(
    (optValue: string) => {
      onChange(optValue);
      setIsOpen(false);
      triggerRef.current?.focus();
    },
    [onChange],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!isOpen) {
          openList();
        } else {
          setHighlightedIndex((prev) => (prev < options.length - 1 ? prev + 1 : 0));
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) {
          openList();
        } else {
          setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1));
        }
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (isOpen && highlightedIndex >= 0 && highlightedIndex < options.length) {
          handleSelect(options[highlightedIndex].value);
        } else if (!isOpen) {
          openList();
        }
      } else if (e.key === 'Escape') {
        if (isOpen) {
          e.stopPropagation();
          setIsOpen(false);
          triggerRef.current?.focus();
        }
      } else if (e.key === 'Tab') {
        setIsOpen(false);
      }
    },
    [isOpen, highlightedIndex, options, handleSelect, openList],
  );

  return (
    <div ref={wrapperRef} className={`${styles.wrapper} ${className ?? ''}`} style={style}>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.trigger}${isOpen ? ` ${styles.triggerOpen}` : ''}`}
        onClick={isOpen ? close : openList}
        onKeyDown={handleKeyDown}
        title={title}
        role="combobox"
        aria-label={ariaLabel}
        disabled={!options.length}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={
          isOpen && options[highlightedIndex] ? `${listId}-item-${highlightedIndex}` : undefined
        }
      >
        <span className={`${styles.triggerLabel}${selected?.parentLabel ? ` ${styles.triggerPath}` : ''}${!selectedLabel ? ` ${styles.placeholder}` : ''}`}>
          {selected?.parentLabel ? (
            <>
              <span className={styles.parentLabel}>{selected.parentLabel}</span>
              <span className={styles.parentSlash}>/</span>
              <span className={styles.ownLabel}>{selectedLabel}</span>
            </>
          ) : selectedLabel || placeholder || '\u00A0'}
        </span>
        <span className={`${styles.caret}${isOpen ? ` ${styles.caretOpen}` : ''}`}>&#x25BE;</span>
      </button>

      {isOpen &&
        container &&
        options.length > 0 &&
        createPortal(
          <ul ref={listRef} id={listId} className={styles.dropdown} role="listbox">
            {options.map((opt, i) => (
              <li
                key={opt.value}
                id={`${listId}-item-${i}`}
                role="option"
                aria-selected={opt.value === value}
                className={[
                  styles.item,
                  i === highlightedIndex ? styles.itemHighlighted : '',
                  opt.value === value ? styles.itemSelected : '',
                  opt.depth !== undefined ? styles.itemTree : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-label={opt.parentLabel ? `${opt.parentLabel} / ${opt.label}` : undefined}
                style={opt.depth ? ({ '--item-depth': opt.depth } as React.CSSProperties) : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelect(opt.value);
                }}
                onMouseEnter={() => setHighlightedIndex(i)}
              >
                {opt.label}
                {opt.depth !== undefined && opt.value === value && <span className={styles.itemCheck} aria-hidden="true">✓</span>}
              </li>
            ))}
          </ul>,
          container,
        )}
    </div>
  );
}
