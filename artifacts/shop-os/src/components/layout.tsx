import { useLocation } from "wouter";
import React, { useState } from "react";
import {
  LayoutDashboard, Users, Car, FileText, FileSpreadsheet,
  Wrench, Package, ClipboardCheck, Calendar, CreditCard,
  UserCircle, Clock, Receipt, Bell, Search, BarChart2, BookOpen, Tags, CarFront, ShoppingCart, Settings2,
  LogOut, Shield, KeyRound, Mail, Truck, AlertTriangle, Plus, Minus, HandCoins, Database, RotateCcw, Send,
} from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarHeader, SidebarMenu, SidebarMenuItem,
  SidebarMenuButton, SidebarProvider, SidebarTrigger, SidebarGroup,
  SidebarGroupLabel, SidebarGroupContent
} from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationsBell } from "@/components/notifications-bell";
import { MessagesBell } from "@/components/messages-bell";
import { GlobalSearch } from "@/components/global-search";

interface NavItem { name: string; href: string; icon: any; resource?: string; action?: string; adminOnly?: boolean }
interface NavGroup {
  label: string;
  items: NavItem[];
  landing?: NavItem;
  collapsible?: boolean;
}

const navGroups: NavGroup[] = [
  { label: "Overview", items: [{ name: "Dashboard", href: "/", icon: LayoutDashboard, resource: "dashboard" }] },
  { label: "Service", items: [
      { name: "Repair Orders", href: "/repair-orders", icon: Wrench, resource: "repair_orders" },
      { name: "Estimates", href: "/estimates", icon: FileText, resource: "estimates" },
      { name: "Declined Work", href: "/declined-work", icon: RotateCcw, resource: "estimates" },
      { name: "Invoices", href: "/invoices", icon: FileSpreadsheet, resource: "invoices" },
      { name: "Appointments", href: "/appointments", icon: Calendar, resource: "appointments" },
      { name: "Booking settings", href: "/appointments/booking-settings", icon: Settings2, resource: "appointments", action: "edit" },
      { name: "Inspections", href: "/inspections", icon: ClipboardCheck, resource: "inspections" },
    ]
  },
  { label: "Management", items: [
      { name: "Customers", href: "/customers", icon: Users, resource: "customers" },
      { name: "Outreach", href: "/outreach", icon: Send, resource: "outreach" },
      { name: "Vehicles", href: "/vehicles", icon: Car, resource: "vehicles" },
      { name: "Inventory", href: "/inventory", icon: Package, resource: "inventory" },
      { name: "Suppliers", href: "/suppliers", icon: Truck, resource: "suppliers" },
      { name: "Payments", href: "/payments", icon: CreditCard, resource: "payments" },
      { name: "Used Cars", href: "/used-cars", icon: CarFront, resource: "used_cars" },
    ]
  },
  { label: "Reports", items: [
      { name: "Purchases", href: "/purchases", icon: ShoppingCart, resource: "purchases" },
      { name: "Reorder Report", href: "/reports/reorder", icon: AlertTriangle, resource: "reports" },
      { name: "Reports", href: "/reports", icon: BarChart2, resource: "reports" },
      { name: "Bookkeeping Export", href: "/reports/bookkeeping", icon: BookOpen, resource: "reports" },
      { name: "Owner Funding", href: "/owner-funding", icon: HandCoins, resource: "reports" },
    ]
  },
  { label: "Compliance", items: [
      { name: "NJMVC Quarterly", href: "/njmvc", icon: ClipboardCheck, resource: "njmvc" },
      { name: "Template Editor", href: "/njmvc/template", icon: Settings2, resource: "njmvc_template" },
    ]
  },
  { label: "Admin", collapsible: true, landing: { name: "Admin Home", href: "/admin", icon: Settings2 },
    items: [
      { name: "Employees", href: "/employees", icon: UserCircle, resource: "employees" },
      { name: "Time Entries", href: "/time-entries", icon: Clock, resource: "time_entries" },
      { name: "Expenses", href: "/expenses", icon: Receipt, resource: "expenses" },
      { name: "Reminders", href: "/reminders", icon: Bell, resource: "reminders" },
      { name: "Customer Categories", href: "/customer-categories", icon: Tags, resource: "customer_categories" },
      { name: "Canned Jobs", href: "/canned-jobs", icon: Wrench, resource: "canned_jobs" },
      { name: "Permissions", href: "/permissions", icon: Shield, resource: "permissions" },
      { name: "Email Templates", href: "/email-templates", icon: Mail, resource: "permissions" },
      { name: "Shop Settings", href: "/settings/shop", icon: Settings2, resource: "permissions" },
      { name: "Payments (Stripe)", href: "/settings/payments", icon: CreditCard, resource: "permissions" },
      { name: "Messaging (SMS)", href: "/settings/messaging", icon: Mail, resource: "permissions" },
      { name: "Database Backups", href: "/settings/backups", icon: Database, adminOnly: true },
    ],
  },
];

function MenuLink({ href, icon: Icon, name, isActive, closeSidebar }: any) {
  const [, navigate] = useLocation();
  return (
    <SidebarMenuButton
      asChild
      isActive={isActive}
      tooltip={name}
      onClick={() => { navigate(href); closeSidebar(); }}
    >
      <button className="flex items-center gap-3">
        <Icon className="h-4 w-4" />
        <span className="font-medium">{name}</span>
      </button>
    </SidebarMenuButton>
  );
}

export function Layout({ children }: { children: React.ReactNode }) {
  const [location, navigate] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({ Admin: true });
  const { user, logout, can, isAdmin } = useAuth();

  const closeSidebar = () => setSidebarOpen(false);
  const initials = user
    ? (user.firstName[0] || "") + (user.lastName[0] || "")
    : "?";

  // Filter nav items by view permission for current user's resource
  const visibleGroups = navGroups
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => (!i.resource || can(i.resource as any, (i.action || "view") as any)) && (!i.adminOnly || isAdmin)),
    }))
    .filter((g) => g.items.length > 0);

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
      <div className="flex h-screen w-full bg-background overflow-hidden">
        <Sidebar className="border-r border-sidebar-border shadow-sm">
          <SidebarHeader className="py-4 px-6 border-b border-sidebar-border">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 bg-primary text-primary-foreground rounded-md flex items-center justify-center font-bold text-xs">
                915
              </div>
              <span className="font-bold text-lg tracking-tight">915motors</span>
            </div>
          </SidebarHeader>

          <SidebarContent>
            {visibleGroups.map((group) => (
              <SidebarGroup key={group.label}>
                {group.collapsible ? (
                  <div className="flex items-center px-3">
                    <button
                      type="button"
                      className={`flex flex-1 items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground ${
                        group.landing && location === group.landing.href ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""
                      }`}
                      onClick={() => group.landing && navigate(group.landing.href)}
                    >
                      {group.landing && <group.landing.icon className="h-4 w-4" />}
                      <span>{group.label}</span>
                    </button>
                    <button
                      type="button"
                      className="ml-1 flex h-8 w-8 items-center justify-center rounded-md text-sidebar-foreground/60 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                      onClick={() => setCollapsedGroups((current) => ({ ...current, [group.label]: !current[group.label] }))}
                      aria-expanded={!collapsedGroups[group.label]}
                      aria-label={`${collapsedGroups[group.label] ? "Expand" : "Collapse"} ${group.label} menu`}
                    >
                      {collapsedGroups[group.label] ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                ) : (
                  <SidebarGroupLabel className="text-sidebar-foreground/60 uppercase tracking-wider text-xs font-semibold px-6 py-2">
                    {group.label}
                  </SidebarGroupLabel>
                )}
                {(!group.collapsible || !collapsedGroups[group.label]) && (
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {group.landing && !group.collapsible && (
                        <SidebarMenuItem className="px-3">
                          <MenuLink
                            href={group.landing.href}
                            icon={group.landing.icon}
                            name={group.landing.name}
                            isActive={location === group.landing.href}
                            closeSidebar={closeSidebar}
                          />
                        </SidebarMenuItem>
                      )}
                      {group.items.map((item) => {
                        const isActive =
                          location === item.href ||
                          (item.href !== "/" && location.startsWith(item.href));
                        return (
                          <SidebarMenuItem key={item.name} className={group.collapsible ? "px-3 pl-6" : "px-3"}>
                            <MenuLink
                              href={item.href}
                              icon={item.icon}
                              name={item.name}
                              isActive={isActive}
                              closeSidebar={closeSidebar}
                            />
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                )}
              </SidebarGroup>
            ))}
          </SidebarContent>
        </Sidebar>

        <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <header className="h-16 flex items-center justify-between px-6 border-b bg-card text-card-foreground">
            <div className="flex items-center gap-4">
              <SidebarTrigger onClick={() => setSidebarOpen(!sidebarOpen)} />
              <GlobalSearch />
            </div>
            <div className="flex items-center gap-3">
              {user && <MessagesBell />}
              {user && <NotificationsBell />}
              {user && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="flex items-center gap-2 hover:bg-muted/50 rounded-md px-2 py-1 transition-colors">
                      <div className="h-8 w-8 rounded-full bg-secondary text-secondary-foreground flex items-center justify-center border border-border text-xs font-bold uppercase">
                        {initials}
                      </div>
                      <div className="hidden md:flex flex-col items-start leading-tight">
                        <span className="text-sm font-medium">{user.firstName} {user.lastName}</span>
                        <span className="text-[10px] text-muted-foreground capitalize">
                          {user.roles.join(", ")}
                        </span>
                      </div>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel>
                      <div className="font-semibold">{user.firstName} {user.lastName}</div>
                      <div className="text-[11px] text-muted-foreground font-mono">{user.username}</div>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {isAdmin && (
                      <>
                        <DropdownMenuItem onClick={() => navigate("/employees")}>
                          <KeyRound className="h-4 w-4 mr-2" /> Employees &amp; Access
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => navigate("/permissions")}>
                          <Shield className="h-4 w-4 mr-2" /> Permissions
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuItem onClick={() => logout()} className="text-destructive">
                      <LogOut className="h-4 w-4 mr-2" /> Sign out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </header>
          <div className="flex-1 overflow-auto bg-muted/20">{children}</div>
        </main>
      </div>
    </SidebarProvider>
  );
}
