"use client";

import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import type { WorkspaceApp } from "@/core/workspace-apps/types";

import { WorkspaceChannelsList } from "./channels/workspace-channels-list";
import { RecentChatList } from "./recent-chat-list";
import { WorkspaceHeader } from "./workspace-header";
import { WorkspaceNavChatList } from "./workspace-nav-chat-list";
import { WorkspaceNavMenu } from "./workspace-nav-menu";

export function WorkspaceSidebar({
  workspaceApps,
  ...props
}: React.ComponentProps<typeof Sidebar> & { workspaceApps: WorkspaceApp[] }) {
  const { open: isSidebarOpen, isMobile } = useSidebar();
  return (
    <>
      <Sidebar variant="sidebar" collapsible="icon" {...props}>
        <SidebarHeader className="py-0">
          <WorkspaceHeader />
        </SidebarHeader>
        <SidebarContent className="overflow-hidden">
          <WorkspaceNavChatList workspaceApps={workspaceApps} />
          <WorkspaceChannelsList />
          {(isMobile || isSidebarOpen) && <RecentChatList />}
        </SidebarContent>
        <SidebarFooter>
          <WorkspaceNavMenu workspaceApps={workspaceApps} />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
    </>
  );
}
