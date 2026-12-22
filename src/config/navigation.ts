import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Crosshair,
  Sliders,
  Cpu,
  Activity,
  BarChart3,
  History,
  ShieldAlert,
  Settings,
  Brain,
} from 'lucide-react';

export type DeltaNavId =
  | 'dashboard'
  | 'strategies'
  | 'options-lab'
  | 'ai-centre'
  | 'intelligence'
  | 'markets'
  | 'performance'
  | 'positions'
  | 'risk'
  | 'settings';

export type DeltaBadgeVariant =
  | 'live'
  | 'paper'
  | 'armed'
  | 'warning'
  | 'danger'
  | 'standby';

export interface DeltaNavItem {
  id: DeltaNavId;
  label: string;
  icon: LucideIcon;
  badge?: string;
  badgeVariant?: DeltaBadgeVariant;
}

/**
 * Single source of truth for primary navigation across Desktop Left Sidebar,
 * Slide-Over Mobile Drawer, and Android Bottom Navigation Bar.
 */
export const DELTA_NAV_ITEMS: DeltaNavItem[] = [
  {
    id: 'dashboard',
    label: 'Trading Desk',
    icon: LayoutDashboard,
    badge: 'Live',
    badgeVariant: 'live',
  },
  {
    id: 'strategies',
    label: 'Sniper Engine',
    icon: Crosshair,
  },
  {
    id: 'options-lab',
    label: 'Options Lab',
    icon: Sliders,
  },
  {
    id: 'ai-centre',
    label: 'AI Command',
    icon: Cpu,
  },
  {
    id: 'intelligence',
    label: 'Intel & Drift Lab',
    icon: Brain,
  },
  {
    id: 'markets',
    label: 'Markets & Risk',
    icon: Activity,
  },
  {
    id: 'performance',
    label: 'Analytics & PnL',
    icon: BarChart3,
  },
  {
    id: 'positions',
    label: 'Positions & Fills',
    icon: History,
    badgeVariant: 'live',
  },
  {
    id: 'risk',
    label: 'Risk Settings',
    icon: ShieldAlert,
  },
  {
    id: 'settings',
    label: 'Settings & Keys',
    icon: Settings,
  },
];

export function resolveActiveNavId(params: {
  currentTab: string;
  isSettingsOpen?: boolean;
  activeStrategySubTab?: 'SNIPER' | 'OPTIONS' | 'COMBINED';
}): DeltaNavId {
  if (params.isSettingsOpen) return 'settings';
  if (params.currentTab === 'dashboard' || params.currentTab === 'terminal') return 'dashboard';
  if (params.currentTab === 'options-lab') return 'options-lab';
  if (params.currentTab === 'strategies') return 'strategies';
  if (params.currentTab === 'performance-dashboard') return 'performance';
  if (
    params.currentTab === 'ai-centre' ||
    params.currentTab === 'intelligence' ||
    params.currentTab === 'markets' ||
    params.currentTab === 'performance' ||
    params.currentTab === 'positions' ||
    params.currentTab === 'risk'
  ) {
    return params.currentTab;
  }
  return 'dashboard';
}
