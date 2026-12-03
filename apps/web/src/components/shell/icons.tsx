import {
  Activity, AlertTriangle, Archive, Ban, Banknote, BarChart3, Bell, BookOpen, Bot, Boxes, BrainCircuit, Building2, CalendarClock, Car, Cctv,
  CircleGauge, CircleHelp, ClipboardCheck, Clock, Coins, Cpu, DatabaseZap, DoorOpen, Eye, FileBadge, Film, Flag, FolderOpen, Footprints, Gauge,
  Gavel, Globe, GraduationCap, Handshake, HardDrive, Headset, History, IdCard, Image, Inbox, Key, KeyRound, Layers, LifeBuoy, ListChecks, Lock,
  Megaphone, Microchip, MonitorPlay, Moon, Network, Package, Plug, Radio, Receipt, Rocket, Scale, ScanFace, ScanSearch, ScrollText, Server,
  Shapes, Share2, Shield, Siren, SlidersHorizontal, Sparkles, Store, Tag, Target, Timer, Trophy, Truck, UserRound, Users, Vault, Volume2,
  Wallet, Webhook, WifiOff, Workflow, Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { NavIcon } from '@/lib/nav';

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  gauge: Gauge, building: Building2, cctv: Cctv, shapes: Shapes, sliders: SlidersHorizontal, bell: Bell, history: History, bot: Bot,
  chart: BarChart3, users: Users, plug: Plug, megaphone: Megaphone, shield: Shield, wallet: Wallet, lock: Lock, siren: Siren,
  scroll: ScrollText, globe: Globe, store: Store, tag: Tag, receipt: Receipt, flag: Flag, cpu: Cpu, alert: AlertTriangle, life: LifeBuoy,
  server: Server, wrench: Wrench, eye: Eye, handshake: Handshake, coins: Coins, target: Target, clipboard: ClipboardCheck, wall: MonitorPlay,
  film: Film, folder: FolderOpen, package: Package, car: Car, clock: Clock, footprints: Footprints, calendar: CalendarClock, key: Key,
  webhook: Webhook, hardDrive: HardDrive, idCard: IdCard, gavel: Gavel, headset: Headset, inbox: Inbox, user: UserRound, help: CircleHelp,
  activity: Activity, boxes: Boxes, truck: Truck, graduation: GraduationCap, banknote: Banknote, listChecks: ListChecks, wifiOff: WifiOff,
  workflow: Workflow, brain: BrainCircuit, rocket: Rocket, radio: Radio, database: DatabaseZap, book: BookOpen, archive: Archive, vault: Vault,
  scan: ScanSearch, moon: Moon, scale: Scale, share: Share2, volume: Volume2, image: Image, gaugeCircle: CircleGauge, ban: Ban, network: Network,
  timer: Timer, trophy: Trophy, fileBadge: FileBadge, scanFace: ScanFace, doorOpen: DoorOpen, cpuChip: Microchip, keyRound: KeyRound,
  sparkles: Sparkles, layers: Layers,
};
