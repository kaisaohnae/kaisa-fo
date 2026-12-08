import type {ReactNode, SVGProps} from 'react';
import type {IllustTool, PathfinderOp} from '@/modules/illust/types';

type IconProps = SVGProps<SVGSVGElement> & {size?: number};

function Svg({size = 20, children, ...props}: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      {children}
    </svg>
  );
}

const TOOL_PATHS: Record<IllustTool, ReactNode> = {
  select: <path d="M5 3l13 9-6 1.2L9 20z" fill="currentColor" />,
  direct: <path d="M5 3l13 9-6 1.2L9 20z" />,
  pen: <><path d="M12 3l6 9-6 9-6-9z" /><circle cx="12" cy="12" r="1.6" /><path d="M12 3v7" /></>,
  rect: <rect x="4" y="6" width="16" height="12" />,
  rounded: <rect x="4" y="6" width="16" height="12" rx="4" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  polygon: <path d="M12 3.5l7.8 5.7-3 9.3H7.2l-3-9.3z" />,
  star: <path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7z" />,
  line: <path d="M5 19L19 5" />,
  rotate: <><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v4h-4" /></>,
  eyedropper: <><path d="M14 4l6 6" /><path d="M17 7L7 17l-3 3 0-3L14 7" /></>,
  hand: <path d="M8 13V6a1.5 1.5 0 0 1 3 0v6V4.5a1.5 1.5 0 0 1 3 0V12V6a1.5 1.5 0 0 1 3 0v8c0 4-2.5 7-6 7-3 0-4.5-1.5-6-4l-2-3.5a1.5 1.5 0 0 1 2.5-1.5z" />,
  zoom: <><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5 5" /></>
};

export const IllustToolIcon = ({tool, ...props}: IconProps & {tool: IllustTool}) => <Svg {...props}>{TOOL_PATHS[tool]}</Svg>;

const PF_PATHS: Record<PathfinderOp, ReactNode> = {
  unite: <path d="M3 3h11v5h7v13H10v-5H3z" fill="currentColor" />,
  minusFront: <><path d="M3 3h11v5h-4v8H3z" fill="currentColor" /><path d="M10 8h11v13H10z" strokeDasharray="2 2" /></>,
  minusBack: <><path d="M3 3h11v13H3z" strokeDasharray="2 2" /><path d="M14 8h7v13H10v-5h4z" fill="currentColor" /></>,
  intersect: <><path d="M3 3h11v13H3zM10 8h11v13H10z" /><path d="M10 8h4v8h-4z" fill="currentColor" /></>,
  exclude: <path d="M3 3h11v5h-4v8H3zM14 8h7v13H10v-5h4z" fill="currentColor" />,
  divide: <><path d="M3 3h11v13H3zM10 8h11v13H10z" /><path d="M10 8v8h4" /></>,
  trim: <><path d="M3 3h11v5h-4v8H3z" /><path d="M10 8h11v13H10z" fill="currentColor" /></>,
  merge: <><path d="M3 3h11v5h7v13H10v-5H3z" /><path d="M3 3h7v13H3z" fill="currentColor" /></>,
  crop: <><path d="M3 3h11v13H3z" strokeDasharray="2 2" /><path d="M10 8h4v8h-4z" fill="currentColor" /><path d="M10 8h11v13H10z" /></>,
  outline: <path d="M3 3h11v13H3zM10 8h11v13H10z" strokeDasharray="3 1.5" />
};


export const PathfinderIcon = ({op, ...props}: IconProps & {op: PathfinderOp}) => <Svg {...props}>{PF_PATHS[op]}</Svg>;

export const IconEye = ({hidden, ...props}: IconProps & {hidden?: boolean}) => (
  <Svg size={14} {...props}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    {hidden && <path d="M3 3l18 18" />}
  </Svg>
);

export const IconLock = ({open, ...props}: IconProps & {open?: boolean}) => (
  <Svg size={14} {...props}>
    <rect x="5" y="11" width="14" height="10" rx="1.5" />
    <path d={open ? 'M8 11V7a4 4 0 0 1 7.5-2' : 'M8 11V7a4 4 0 0 1 8 0v4'} />
  </Svg>
);

export const IconLayerAction = ({action, ...props}: IconProps & {action: 'add' | 'remove' | 'up' | 'down'}) => (
  <Svg size={18} {...props}>
    {action === 'add' && <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M12 8v8M8 12h8" /></>}
    {action === 'remove' && <><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></>}
    {action === 'up' && <path d="M12 19V5M6 11l6-6 6 6" />}
    {action === 'down' && <path d="M12 5v14M6 13l6 6 6-6" />}
  </Svg>
);
