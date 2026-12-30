import type { Icon } from "@phosphor-icons/react";
import {
  BugIcon,
  DatabaseIcon,
  GearSixIcon,
  PlayCircleIcon,
  SquaresFourIcon,
  UsersIcon,
} from "@phosphor-icons/react";

type ProjectPage =
  | "/project/$projectId"
  | "/project/$projectId/people"
  | "/project/$projectId/recordings"
  | "/project/$projectId/errors"
  | "/project/$projectId/sql"
  | "/project/$projectId/settings";

export interface NavItem {
  readonly label: string;
  readonly icon: Icon;
  readonly to: ProjectPage;
  readonly exact: boolean;
}

export const navItems: readonly NavItem[] = [
  {
    label: "Dashboard",
    icon: SquaresFourIcon,
    to: "/project/$projectId",
    exact: true,
  },
  {
    label: "People",
    icon: UsersIcon,
    to: "/project/$projectId/people",
    exact: false,
  },
  {
    label: "Recordings",
    icon: PlayCircleIcon,
    to: "/project/$projectId/recordings",
    exact: false,
  },
  {
    label: "Errors",
    icon: BugIcon,
    to: "/project/$projectId/errors",
    exact: false,
  },
  {
    label: "SQL",
    icon: DatabaseIcon,
    to: "/project/$projectId/sql",
    exact: false,
  },
];

export const settingsNavItem: NavItem = {
  label: "Settings",
  icon: GearSixIcon,
  to: "/project/$projectId/settings",
  exact: false,
};
