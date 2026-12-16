import { useState } from "react";
import { Outlet, Link, useLocation } from "react-router-dom";
import {
  Box, CssBaseline, Drawer, Toolbar, AppBar,
  Typography, IconButton, alpha,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import MenuIcon from "@mui/icons-material/Menu";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import HandshakeOutlinedIcon    from "@mui/icons-material/HandshakeOutlined";
import ViewListOutlinedIcon     from "@mui/icons-material/ViewListOutlined";
import DiamondOutlinedIcon      from "@mui/icons-material/DiamondOutlined";
import ReceiptLongOutlinedIcon  from "@mui/icons-material/ReceiptLongOutlined";
import DashboardOutlinedIcon    from "@mui/icons-material/DashboardOutlined";
import FormatListBulletedIcon   from "@mui/icons-material/FormatListBulleted";
import LocalShippingOutlinedIcon from "@mui/icons-material/LocalShippingOutlined";
import StorefrontOutlinedIcon   from "@mui/icons-material/StorefrontOutlined";
import FactCheckOutlinedIcon    from "@mui/icons-material/FactCheckOutlined";
import Inventory2OutlinedIcon   from "@mui/icons-material/Inventory2Outlined";
import PendingActionsOutlinedIcon from "@mui/icons-material/PendingActionsOutlined";
import PublicOutlinedIcon from "@mui/icons-material/PublicOutlined";
import RequestQuoteOutlinedIcon from "@mui/icons-material/RequestQuoteOutlined";
import { useColorMode } from "../theme/ColorModeContext";
import { makeG } from "../utils/dashboardTokens";
import GlobalSearch from "../components/GlobalSearch";

const drawerWidth = 260;
const MONO  = '"JetBrains Mono", ui-monospace, monospace';
const SERIF = '"Fraunces", serif';

// 📦 หน้ากลุ่มสต๊อก — ใน sidebar เหลือเมนูเดียว แล้วสลับหน้าด้วยแถบ switch ด้านบน
const STOCK_GROUP = [
  { label: 'สต๊อกทองแท่ง',      short: 'สต๊อก',     path: '/bar-stock',         Icon: Inventory2OutlinedIcon },
  { label: 'ค้างส่งทองลูกค้า',   short: 'ค้างส่ง',    path: '/bar-pending',       Icon: PendingActionsOutlinedIcon },
  { label: 'พอร์ตทองบนเว็บ',    short: 'พอร์ตเว็บ',  path: '/web-port',          Icon: PublicOutlinedIcon },
  { label: 'หยิบทองจากร้านส่ง', short: 'ร้านส่ง',    path: '/wholesaler-pickup', Icon: LocalShippingOutlinedIcon },
];
const STOCK_PATHS = STOCK_GROUP.map(s => s.path);

const NAV = [
  {
    section: 'หน้าหลัก',
    items: [
      { label: 'Dashboard',    path: '/',                       Icon: DashboardOutlinedIcon   },
    ],
  },
  {
    section: 'บันทึกรายการ',
    items: [
      { label: 'ทองแท่ง',           path: '/bar',                     Icon: ViewListOutlinedIcon    },
      { label: 'ทองรูปพรรณ',       path: '/ornament',                Icon: DiamondOutlinedIcon     },
      { label: 'ธุรกรรมทองทั้งหมด', path: '/all-transactions-create', Icon: ReceiptLongOutlinedIcon },
      { label: 'จำนำทอง',           path: '/pawn',                    Icon: HandshakeOutlinedIcon   },
      { label: 'สต๊อก & ร้านส่ง',    path: '/bar-stock',               Icon: Inventory2OutlinedIcon, group: STOCK_PATHS },
    ],
  },
  {
    section: 'รายการ',
    items: [
      { label: 'รายการทองแท่ง',       path: '/bar-list',                Icon: FormatListBulletedIcon  },
      { label: 'รายการทองรูปพรรณ',   path: '/ornament-list',           Icon: FormatListBulletedIcon  },
      { label: 'รายการธุรกรรม',       path: '/all-transactions-list',   Icon: FormatListBulletedIcon  },
      { label: 'รายการจำนำ',          path: '/pawn-list',               Icon: FormatListBulletedIcon  },
      { label: 'รายการหยิบจากร้านส่ง', path: '/wholesaler-pickup-list', Icon: StorefrontOutlinedIcon },
      { label: 'รายงานภาษีขาย',        path: '/tax-invoice-report',     Icon: RequestQuoteOutlinedIcon },
    ],
  },
  {
    section: 'ระบบ',
    items: [
      { label: 'ประวัติการเปลี่ยนแปลง', path: '/audit-log', Icon: FactCheckOutlinedIcon },
    ],
  },
];

function NavItem({ label, path, Icon, active, G }: {
  label: string; path: string; active: boolean;
  Icon: React.ElementType; G: ReturnType<typeof makeG>;
}) {
  return (
    <Box component={Link} to={path}
      sx={{
        display: 'flex', alignItems: 'center', gap: 1.25,
        px: 2, py: 0.875, mx: 1, borderRadius: '9px',
        textDecoration: 'none', transition: 'all .15s',
        bgcolor: active ? alpha(G.accent, 0.1) : 'transparent',
        color:   active ? G.accent : G.textSub,
        borderLeft: active ? `3px solid ${G.accent}` : '3px solid transparent',
        fontWeight: active ? 600 : 400,
        '&:hover': { bgcolor: alpha(G.accent, 0.07), color: G.accent },
      }}>
      <Icon sx={{ fontSize: 17, flexShrink: 0 }} />
      <Typography sx={{ fontSize: 13.5, fontWeight: 'inherit', color: 'inherit', lineHeight: 1 }}>
        {label}
      </Typography>
    </Box>
  );
}

function SectionLabel({ label, G }: { label: string; G: ReturnType<typeof makeG> }) {
  return (
    <Typography sx={{
      fontSize: 10, fontWeight: 700, color: G.textFaint,
      textTransform: 'uppercase', letterSpacing: '.12em',
      fontFamily: MONO, px: 3, pt: 2.5, pb: 0.75,
    }}>
      {label}
    </Typography>
  );
}

/** แถบ switch แบบ pill ด้านบนของหน้ากลุ่มสต๊อก (ตาม mockup) */
function StockSwitcher({ pathname, G }: { pathname: string; G: ReturnType<typeof makeG> }) {
  const theme = useTheme();
  return (
    <Box sx={{
      position: 'sticky', top: 56, zIndex: theme.zIndex.appBar - 1,
      display: 'flex', gap: 1, alignItems: 'center',
      px: { xs: 1.5, sm: 3, md: 4 }, py: 1.25,
      bgcolor: alpha(G.bg, 0.88), backdropFilter: 'blur(14px)',
      borderBottom: `1px solid ${G.border}`,
      overflowX: 'auto', whiteSpace: 'nowrap', scrollbarWidth: 'none',
      '&::-webkit-scrollbar': { display: 'none' },
    }}>
      {STOCK_GROUP.map(({ label, short, path, Icon }) => {
        const active = pathname === path;
        return (
          <Box key={path} component={Link} to={path}
            sx={{
              display: 'inline-flex', alignItems: 'center', gap: 0.75, flexShrink: 0,
              px: { xs: 1.5, sm: 2.25 }, py: 0.875, borderRadius: 999,
              fontFamily: '"Kanit", "Sarabun", sans-serif', fontSize: { xs: 12.5, sm: 13.5 },
              fontWeight: active ? 500 : 400, textDecoration: 'none', transition: 'all .18s ease',
              border: `1px solid ${active ? theme.palette.primary.main : G.border}`,
              bgcolor: active ? theme.palette.primary.main : 'transparent',
              color: active ? theme.palette.primary.contrastText : G.textMuted,
              boxShadow: active ? `0 8px 24px -14px ${alpha(theme.palette.primary.main, 0.7)}` : 'none',
              '&:hover': active ? {} : { color: G.text, borderColor: G.borderStrong },
            }}>
            <Icon sx={{ fontSize: 16 }} />
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{label}</Box>
            <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{short}</Box>
          </Box>
        );
      })}
    </Box>
  );
}

export default function MainLayout() {
  const theme = useTheme();
  const G = makeG(theme);
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const colorMode = useColorMode();

  const drawer = (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: G.paper }}>
      {/* Brand */}
      <Box sx={{ px: 3, py: 2.5, borderBottom: `1px solid ${G.border}` }}>
        <Typography sx={{
          fontFamily: SERIF, fontSize: 18, fontWeight: 600,
          color: G.accent, letterSpacing: '-.01em', lineHeight: 1.1,
        }}>
          ห้างทอง
        </Typography>
        <Typography sx={{ fontSize: 11, color: G.textMuted, fontFamily: MONO, mt: 0.25 }}>
          Gold Management System
        </Typography>
      </Box>

      {/* Nav */}
      <Box sx={{ flex: 1, overflowY: 'auto', py: 1 }}>
        {NAV.map(group => (
          <Box key={group.section}>
            <SectionLabel label={group.section} G={G} />
            {group.items.map(item => (
              <NavItem
                key={item.path}
                label={item.label}
                path={item.path}
                Icon={item.Icon}
                active={item.group ? item.group.includes(location.pathname)
                  : item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path)}
                G={G}
              />
            ))}
          </Box>
        ))}
      </Box>

      {/* Footer */}
      <Box sx={{ px: 3, py: 2, borderTop: `1px solid ${G.border}` }}>
        <Typography sx={{ fontSize: 10.5, color: G.textFaint, fontFamily: MONO }}>
          v1.0 · {new Date().getFullYear()}
        </Typography>
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: "flex" }}>
      <CssBaseline />

      {/* AppBar */}
      <AppBar position="fixed" elevation={0} sx={{
        bgcolor: G.paper,
        borderBottom: `1px solid ${G.border}`,
        color: G.text,
        width: { md: `calc(100% - ${drawerWidth}px)` },
        ml: { md: `${drawerWidth}px` },
        zIndex: theme.zIndex.drawer + 1,
      }}>
        <Toolbar sx={{ justifyContent: 'space-between', minHeight: '56px !important', px: { xs: 2, md: 3 } }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <IconButton edge="start" onClick={() => setMobileOpen(o => !o)}
              sx={{ color: G.textSub, display: { md: 'none' } }}>
              <MenuIcon />
            </IconButton>
            <Typography sx={{ fontFamily: SERIF, fontSize: 17, fontWeight: 600, color: G.accent, display: { xs: 'block', md: 'none' }, whiteSpace: 'nowrap', flexShrink: 0 }}>
              ห้างทอง
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flex: 1, justifyContent: 'flex-end' }}>
            <GlobalSearch />
            <IconButton onClick={colorMode.toggle}
              aria-label="toggle color mode"
              size="small"
              sx={{ color: G.textSub, bgcolor: G.bg, border: `1px solid ${G.border}`, borderRadius: '8px', p: '6px',
                '&:hover': { borderColor: G.accent, color: G.accent } }}>
              {colorMode.mode === "dark"
                ? <LightModeOutlinedIcon sx={{ fontSize: 18 }} />
                : <DarkModeOutlinedIcon sx={{ fontSize: 18 }} />}
            </IconButton>
          </Box>
        </Toolbar>
      </AppBar>

      {/* Sidebar — mobile */}
      <Drawer variant="temporary" open={mobileOpen} onClose={() => setMobileOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{ display: { xs: 'block', md: 'none' }, '& .MuiDrawer-paper': { width: drawerWidth, boxSizing: 'border-box', border: 'none' } }}>
        {drawer}
      </Drawer>

      {/* Sidebar — desktop permanent */}
      <Drawer variant="permanent"
        sx={{ display: { xs: 'none', md: 'block' }, width: drawerWidth, flexShrink: 0,
          '& .MuiDrawer-paper': { width: drawerWidth, boxSizing: 'border-box', border: 'none',
            borderRight: `1px solid ${G.border}` } }}>
        {drawer}
      </Drawer>

      {/* Main */}
      <Box component="main" sx={{ flexGrow: 1, minHeight: '100vh', bgcolor: G.bg,
        minWidth: 0, overflowX: 'hidden',
        width: { xs: '100%', md: `calc(100% - ${drawerWidth}px)` } }}>
        <Toolbar sx={{ minHeight: '56px !important' }} />
        {STOCK_PATHS.includes(location.pathname) && <StockSwitcher pathname={location.pathname} G={G} />}
        <Outlet />
      </Box>
    </Box>
  );
}
