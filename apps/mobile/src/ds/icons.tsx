/**
 * Icon set: lucide (same glyphs as the web panel). Severity shapes are fixed:
 * critical = octagon, high = triangle, medium = diamond, low = circle, info = info.
 */
import type { LucideIcon } from 'lucide-react-native';
import {
  Activity, AlarmClock, Archive, ArrowLeft, ArrowRight, AudioLines, BadgeCheck, Bell, BellOff, BellRing, Bot, Building2, Calendar, CalendarOff,
  Camera, CameraOff, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock,
  CloudOff, CloudUpload, Cpu, Diamond, Download, Ear, Eye, EyeOff, Film, Filter, Fingerprint, Flag, Flame, Gauge, Globe, Grid2x2, HardDrive, Hash,
  History, House, Image as ImageIcon, Info, KeyRound, Languages, Layers, LayoutGrid, Link2, List, ListChecks, Loader, Lock, LockOpen, LogOut, Mail,
  Map as MapIcon, MapPin, Maximize2, Menu, MessageSquare, Mic, MicOff, Minimize2, Monitor, Moon, MoreHorizontal, Navigation, OctagonAlert, Package,
  Pause, PenLine, Phone, PhoneCall, PictureInPicture2, Play, Plus, Radio, RefreshCw, Router, RotateCcw, ScanLine, ScanSearch, Search, Send, Server,
  Settings, Share2, Shield, ShieldAlert, ShieldCheck, ShieldOff, SkipBack, SkipForward, Smartphone, Sparkles, Square, Store, Sun, Tag, ThumbsDown,
  Timer, TimerReset, TrendingDown, TrendingUp, TriangleAlert, Undo2, Upload, User, UserRound, Users, Video, VideoOff, Volume2, Wifi, WifiOff, Wrench, X, Zap,
} from 'lucide-react-native';

import type { Severity } from '@/api/types';

import { useTheme } from './theme';

export const I = {
  Activity, AlarmClock, Archive, ArrowLeft, ArrowRight, AudioLines, BadgeCheck, Bell, BellOff, BellRing, Bot, Building2, Calendar, CalendarOff,
  Camera, CameraOff, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock,
  CloudOff, CloudUpload, Cpu, Diamond, Download, Ear, Eye, EyeOff, Film, Filter, Fingerprint, Flag, Flame, Gauge, Globe, Grid2x2, HardDrive, Hash,
  History, House, ImageIcon, Info, KeyRound, Languages, Layers, LayoutGrid, Link2, List, ListChecks, Loader, Lock, LockOpen, LogOut, Mail,
  MapIcon, MapPin, Maximize2, Menu, MessageSquare, Mic, MicOff, Minimize2, Monitor, Moon, MoreHorizontal, Navigation, OctagonAlert, Package,
  Pause, PenLine, Phone, PhoneCall, PictureInPicture2, Play, Plus, Radio, RefreshCw, Router, RotateCcw, ScanLine, ScanSearch, Search, Send, Server,
  Settings, Share2, Shield, ShieldAlert, ShieldCheck, ShieldOff, SkipBack, SkipForward, Smartphone, Sparkles, Square, Store, Sun, Tag, ThumbsDown,
  Timer, TimerReset, TrendingDown, TrendingUp, TriangleAlert, Undo2, Upload, User, UserRound, Users, Video, VideoOff, Volume2, Wifi, WifiOff, Wrench, X, Zap,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof I;
export type { LucideIcon };

export const SEVERITY_ICON: Record<Severity, LucideIcon> = { critical: OctagonAlert, high: TriangleAlert, medium: Diamond, low: Circle, info: Info };
export const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
export const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** Decorative by default (hidden from screen readers); the surrounding control carries the label. */
export function Icon({ as: Cmp, size = 18, color, strokeWidth = 2 }: { as: LucideIcon; size?: number; color?: string; strokeWidth?: number }) {
  const { c } = useTheme();
  return <Cmp size={size} color={color ?? c.foreground} strokeWidth={strokeWidth} accessible={false} importantForAccessibility="no" />;
}
