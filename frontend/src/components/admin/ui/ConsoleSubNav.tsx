import React, { useRef } from 'react';
import { ConsoleIcon, type ConsoleIconName } from './ConsoleIcons';

export interface ConsoleSubNavItem {
  id: string;
  label: string;
  icon?: ConsoleIconName;
  badge?: number | string;
  highlight?: 'emerald' | 'gold' | 'cyan';
}

interface ConsoleSubNavProps {
  label: string;
  items: ConsoleSubNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  variant?: 'admin' | 'super_admin';
  rightSlot?: React.ReactNode;
}

export const ConsoleSubNav: React.FC<ConsoleSubNavProps> = ({
  label,
  items,
  activeId,
  onSelect,
  variant = 'admin',
  rightSlot,
}) => {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const target = items[nextIdx];
      onSelect(target.id);
      const btn = buttonRefs.current[nextIdx];
      if (btn) {
        btn.focus();
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  };

  return (
    <div className={`console-subnav-bar ${variant === 'super_admin' ? 'is-vault' : ''}`}>
      <div className="console-subnav-list" role="tablist" aria-label={label}>
        {items.map((item, idx) => {
          const isSelected = item.id === activeId;
          return (
            <button
              key={item.id}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              className={`console-subnav-tab ${isSelected ? 'is-active' : ''} ${item.highlight ? `is-highlight-${item.highlight}` : ''}`.trim()}
              onClick={() => onSelect(item.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
            >
              {item.icon && <ConsoleIcon name={item.icon} size={14} />}
              <span>{item.label}</span>
              {item.badge !== undefined && (
                <span className="console-subnav-badge">{item.badge}</span>
              )}
            </button>
          );
        })}
      </div>
      {rightSlot && <div className="console-subnav-actions">{rightSlot}</div>}
    </div>
  );
};
