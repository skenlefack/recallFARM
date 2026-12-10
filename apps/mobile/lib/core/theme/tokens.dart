import 'package:flutter/material.dart';

/// Design tokens. Layout, radii and texts follow docs/design/Mobile*.dc.html; the blue palette
/// deliberately departs from the navy mock-ups (decision D-16, 2026-12-10).
class RfColors {
  RfColors._();

  // Bright blue surfaces (Fluent-style, D-16)
  static const bg = Color(0xFF0A64B0);
  static const navBg = Color(0xFF005A9E);
  static const panel = Color(0xFF085498);
  static const panel2 = Color(0xFF064A87);
  static const panelDeep = Color(0xFF003F73); // camera tile
  static const line = Color(0xFF3F92D6); // panel border
  static const lineSoft = Color(0xFF2A7FC6); // list separators, nav top border
  static const border = Color(0xFF8CC3EE); // inputs, chips, outlines
  static const dashed = Color(0xFFA9D4F6); // IoT-filled field
  static const gridLine = Color(0xFF1272BE);

  // Dark ink for text/icons placed on lime, amber and coral fills (D-16)
  static const ink = Color(0xFF05294D);

  // Text on blue
  static const text = Color(0xFFFFFFFF);
  static const textMuted = Color(0xFFE3F1FC);
  static const textSoft = Color(0xFFF0F8FE);
  static const chevron = Color(0xFFCFE5F8);
  static const onLimeButtonText = Color(0xFFFFFFFF);

  // Accents
  static const lime = Color(0xFFC8F169);
  static const brand = Color(0xFF0078D4);
  static const cyan = Color(0xFF8FE3FF);
  static const amber = Color(0xFFF4B04F);
  static const amberBorder = Color(0xFF5A4527);
  static const coral = Color(0xFFFF7D5C);
  static const error = Color(0xFFFF7D5C);
  // Readable variants for small text placed on the blue surfaces (AA, D-16)
  static const errorText = Color(0xFFFFD9CF);
  static const cyanText = Color(0xFFBDEFFF);

  // Amber warning panel (MobileFerme / MobileGenealogie)
  static const amberPanel = Color(0xFF2A1D14);
  static const amberText = Color(0xFFF4D3A0);
  static const amberStrong = Color(0xFFFBE3BE);
  static const amberMuted = Color(0xFFC9A879);

  // Critical alert (MobileAlerte)
  static const alertBg = Color(0xFF1A0E0A);
  static const alertText = Color(0xFFFFF1EC);
  static const alertMuted = Color(0xFFE0C2B8);
  static const alertStatus = Color(0xFFE0A898);
  static const alertLine = Color(0xFF5C2D20);
  static const alertTrack = Color(0xFF3A1F17);
  static const alertFaint = Color(0xFFA88C83);

  // Genealogy cards
  static const sireBg = Color(0xFF0A5296);
  static const damBg = Color(0xFF123F4A);
  static const ancestorBg = Color(0xFF3A1F17);
  static const ancestorText = Color(0xFFFFD2C4);

  // Light "cream" theme (MobileChien)
  static const cream = Color(0xFFF3F1EA);
  static const creamText = Color(0xFF0A3F73);
  static const creamMuted = Color(0xFF4F5D57);
  static const creamAvatar = Color(0xFFDED9CC);
  static const creamLine = Color(0xFFB9B2A1);
  static const creamCardBorder = Color(0xFFDED9CC);
  static const creamOk = Color(0xFF2F6B3F);
  static const creamDue = Color(0xFFC77A12);
  static const brandOutline = Color(0xFF106EBE);
  static const white = Color(0xFFFFFFFF);
}

class RfRadii {
  RfRadii._();
  static const double hero = 24; // "À faire aujourd'hui", rabies card
  static const double tile = 18; // KPI tiles, sensor tiles
  static const double alertTile = 22;
  static const double input = 16; // stepper buttons, banners
  static const double field = 14; // plain inputs
  static const double pill = 999;
}

class RfSpace {
  RfSpace._();
  static const double gutter = 20; // screen horizontal padding
  static const double gap = 16; // vertical gap between blocks
  static const double minTouch = 48; // accessibility
}
