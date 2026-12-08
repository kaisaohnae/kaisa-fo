import {KAISA_HOME_URL} from '@/config/kaisa-navigation';
import IconLogo from '@/components/icons/common/icon-logo';

export type IllustMenuKey = 'file' | 'edit' | 'object' | 'select' | 'layer' | 'view' | 'window';
export type IllustMenuItem = {label: string; shortcut?: string; action: () => void; disabled?: boolean};

const MENUS: IllustMenuKey[] = ['file', 'edit', 'object', 'select', 'layer', 'view', 'window'];
export const ILLUST_ACCENT = '#ff8a00';

type Props = {
  open: IllustMenuKey | null;
  items: Record<IllustMenuKey, IllustMenuItem[]>;
  documentLabel: string;
  onOpenChange: (menu: IllustMenuKey | null) => void;
};

export function IllustMenubar({open, items, documentLabel, onOpenChange}: Props) {
  return (
    <div className="illust-menubar" onClick={event => event.stopPropagation()}>
      <a className="illust-menubar__logo" href={KAISA_HOME_URL} aria-label="Kaisa">
        <IconLogo width={52} height={22} accentColor={ILLUST_ACCENT} />
      </a>
      {MENUS.map(menu => (
        <div key={menu} className={`illust-menubar__item${open === menu ? ' is-open' : ''}`}>
          <button
            type="button"
            className="illust-menubar__btn"
            onClick={() => onOpenChange(open === menu ? null : menu)}
            onMouseEnter={() => open && onOpenChange(menu)}
          >
            {menu[0].toUpperCase() + menu.slice(1)}
          </button>
          {open === menu && (
            <div className="illust-menu">
              {items[menu].map(item => (
                <button
                  key={item.label}
                  type="button"
                  className="illust-menu__item"
                  disabled={item.disabled}
                  onClick={() => { item.action(); onOpenChange(null); }}
                >
                  <span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="illust-menubar__doc">{documentLabel}</div>
    </div>
  );
}
