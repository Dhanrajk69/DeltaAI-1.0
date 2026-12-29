import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Crosshair,
  Sliders,
  Cpu,
  BarChart3,
  ShieldAlert,
  Settings,
} from 'lucide-react';

export type DeltaNavId =
  | 'dashboard'
  | 'strategies'
  | 'options-lab'
  | 'ai-centre'
  | 'performance'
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
 * Single source of truth for consolidated 7-workspace primary navigation across
 * Desktop Left Sidebar, Slide-Over Mobile Drawer, and Mobile Bottom Navigation Bar.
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
    label: 'AI Lab',
    icon: Cpu,
    badge: 'AI',
    badgeVariant: 'armed',
  },
  {
    id: 'performance',
    label: 'Analytics & Drift',
    icon: BarChart3,
  },
  {
    id: 'risk',
    label: 'Markets & Risk',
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
  if (params.currentTab === 'strategies') return 'strategies';
  if (params.currentTab === 'options-lab') return 'options-lab';
  if (params.currentTab === 'ai-centre') return 'ai-centre';
  if (
    params.currentTab === 'performance' ||
    params.currentTab === 'performance-dashboard' ||
    params.currentTab === 'intelligence' ||
    params.currentTab === 'positions'
  ) {
    return 'performance';
  }
  if (params.currentTab === 'risk' || params.currentTab === 'markets') return 'risk';
  return 'dashboard';
}

