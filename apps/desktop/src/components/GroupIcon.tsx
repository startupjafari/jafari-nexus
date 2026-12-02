import {
  Cloud,
  Code2,
  Cpu,
  Database,
  FlaskConical,
  Folder,
  Globe,
  Server,
  Shield,
  Star,
  SquareTerminal,
  User,
  type LucideIcon,
} from 'lucide-react';

/** Must match GROUP_ICONS in crates/jafari-storage/src/groups.rs. */
export const GROUP_ICONS: Record<string, LucideIcon> = {
  server: Server,
  shield: Shield,
  code: Code2,
  flask: FlaskConical,
  user: User,
  database: Database,
  cloud: Cloud,
  cpu: Cpu,
  globe: Globe,
  folder: Folder,
  star: Star,
  terminal: SquareTerminal,
};

/** The group's icon in its colour; 16 px — the app's icon size — unless told otherwise. */
export function GroupIcon({
  icon,
  color,
  size = 16,
}: {
  icon: string;
  color: string;
  size?: number;
}) {
  const Icon = GROUP_ICONS[icon] ?? Folder;
  return <Icon size={size} style={{ color }} aria-hidden />;
}
