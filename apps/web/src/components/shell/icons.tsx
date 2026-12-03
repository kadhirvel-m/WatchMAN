import {
  AlertTriangle, BarChart3, Bell, Bot, Building2, Cctv, ClipboardCheck, Coins, Cpu, Eye, Flag, Gauge, Globe, Handshake, History, LifeBuoy,
  Lock, Megaphone, MonitorPlay, Plug, Receipt, ScrollText, Server, Shapes, Shield, Siren, SlidersHorizontal, Store, Tag, Target, Users, Wallet, Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { NavIcon } from '@/lib/nav';

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  gauge: Gauge, building: Building2, cctv: Cctv, shapes: Shapes, sliders: SlidersHorizontal, bell: Bell, history: History, bot: Bot,
  chart: BarChart3, users: Users, plug: Plug, megaphone: Megaphone, shield: Shield, wallet: Wallet, lock: Lock, siren: Siren,
  scroll: ScrollText, globe: Globe, store: Store, tag: Tag, receipt: Receipt, flag: Flag, cpu: Cpu, alert: AlertTriangle, life: LifeBuoy,
  server: Server, wrench: Wrench, eye: Eye, handshake: Handshake, coins: Coins, target: Target, clipboard: ClipboardCheck, wall: MonitorPlay,
};
