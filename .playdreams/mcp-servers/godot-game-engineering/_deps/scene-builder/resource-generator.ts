/**
 * Resource Generator
 *
 * Generates Godot .tres resource files for common resource types.
 * Focuses on the most commonly needed types for game development.
 */

import type { ResourceDocument } from "./types";

// ---------------------------------------------------------------------------
// .tres serialization
// ---------------------------------------------------------------------------

/**
 * Serialize a ResourceDocument to .tres text format.
 */
export function serializeResource(doc: ResourceDocument): string {
  const lines: string[] = [];
  const loadSteps = doc.extResources.length + doc.subResources.length;

  // Header
  let header = `[gd_resource type="${doc.type}"`;
  if (loadSteps > 0) {
    header += ` load_steps=${loadSteps + 1}`;
  }
  header += " format=3";
  if (doc.uid) {
    header += ` uid="${doc.uid}"`;
  }
  header += "]";
  lines.push(header);

  // Ext resources
  if (doc.extResources.length > 0) {
    lines.push("");
    for (const res of doc.extResources) {
      let line = `[ext_resource type="${res.type}"`;
      if (res.uid) line += ` uid="${res.uid}"`;
      line += ` path="${res.path}" id="${res.id}"]`;
      lines.push(line);
    }
  }

  // Sub resources
  for (const sub of doc.subResources) {
    lines.push("");
    lines.push(`[sub_resource type="${sub.type}" id="${sub.id}"]`);
    for (const [key, value] of Object.entries(sub.properties)) {
      lines.push(`${key} = ${value}`);
    }
  }

  // Main resource properties
  if (Object.keys(doc.properties).length > 0) {
    lines.push("");
    lines.push("[resource]");
    for (const [key, value] of Object.entries(doc.properties)) {
      lines.push(`${key} = ${value}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Theme resource
// ---------------------------------------------------------------------------

export interface ThemeConfig {
  /** Font size for default text */
  defaultFontSize?: number;
  /** Panel background color as Color(r, g, b, a) */
  panelBgColor?: string;
  /** Button font color */
  buttonFontColor?: string;
  /** Button background color */
  buttonBgColor?: string;
  /** Label font color */
  labelFontColor?: string;
}

/**
 * Generate a Godot Theme resource (.tres).
 */
export function generateTheme(config: ThemeConfig): ResourceDocument {
  const properties: Record<string, string> = {};

  if (config.defaultFontSize !== undefined) {
    properties["default_font_size"] = String(config.defaultFontSize);
  }
  if (config.labelFontColor) {
    properties["Label/colors/font_color"] = config.labelFontColor;
  }
  if (config.buttonFontColor) {
    properties["Button/colors/font_color"] = config.buttonFontColor;
  }

  const subResources = [];

  if (config.panelBgColor) {
    subResources.push({
      id: "StyleBoxFlat_panel",
      type: "StyleBoxFlat",
      properties: {
        bg_color: config.panelBgColor,
      },
    });
    properties["Panel/styles/panel"] = 'SubResource("StyleBoxFlat_panel")';
  }

  if (config.buttonBgColor) {
    subResources.push({
      id: "StyleBoxFlat_button_normal",
      type: "StyleBoxFlat",
      properties: {
        bg_color: config.buttonBgColor,
        corner_radius_top_left: "4",
        corner_radius_top_right: "4",
        corner_radius_bottom_right: "4",
        corner_radius_bottom_left: "4",
      },
    });
    properties["Button/styles/normal"] =
      'SubResource("StyleBoxFlat_button_normal")';
  }

  return {
    type: "Theme",
    extResources: [],
    subResources,
    properties,
  };
}

// ---------------------------------------------------------------------------
// StyleBoxFlat resource
// ---------------------------------------------------------------------------

export interface StyleBoxFlatConfig {
  bgColor: string;
  borderWidthLeft?: number;
  borderWidthTop?: number;
  borderWidthRight?: number;
  borderWidthBottom?: number;
  borderColor?: string;
  cornerRadiusTL?: number;
  cornerRadiusTR?: number;
  cornerRadiusBR?: number;
  cornerRadiusBL?: number;
}

export function generateStyleBoxFlat(
  config: StyleBoxFlatConfig,
): ResourceDocument {
  const properties: Record<string, string> = {
    bg_color: config.bgColor,
  };

  if (config.borderWidthLeft !== undefined)
    properties.border_width_left = String(config.borderWidthLeft);
  if (config.borderWidthTop !== undefined)
    properties.border_width_top = String(config.borderWidthTop);
  if (config.borderWidthRight !== undefined)
    properties.border_width_right = String(config.borderWidthRight);
  if (config.borderWidthBottom !== undefined)
    properties.border_width_bottom = String(config.borderWidthBottom);
  if (config.borderColor) properties.border_color = config.borderColor;
  if (config.cornerRadiusTL !== undefined)
    properties.corner_radius_top_left = String(config.cornerRadiusTL);
  if (config.cornerRadiusTR !== undefined)
    properties.corner_radius_top_right = String(config.cornerRadiusTR);
  if (config.cornerRadiusBR !== undefined)
    properties.corner_radius_bottom_right = String(config.cornerRadiusBR);
  if (config.cornerRadiusBL !== undefined)
    properties.corner_radius_bottom_left = String(config.cornerRadiusBL);

  return {
    type: "StyleBoxFlat",
    extResources: [],
    subResources: [],
    properties,
  };
}

// ---------------------------------------------------------------------------
// AudioBusLayout resource
// ---------------------------------------------------------------------------

export interface AudioBusConfig {
  name: string;
  volume?: number;
  mute?: boolean;
  solo?: boolean;
}

export function generateAudioBusLayout(
  buses: AudioBusConfig[],
): ResourceDocument {
  const properties: Record<string, string> = {};

  // Bus 0 is always "Master" in Godot
  for (let i = 0; i < buses.length; i++) {
    const bus = buses[i];
    const prefix = `bus/${i}`;
    properties[`${prefix}/name`] = `"${bus.name}"`;
    if (bus.volume !== undefined) {
      properties[`${prefix}/volume_db`] = String(bus.volume);
    }
    if (bus.mute) {
      properties[`${prefix}/mute`] = "true";
    }
    if (bus.solo) {
      properties[`${prefix}/solo`] = "true";
    }
  }

  return {
    type: "AudioBusLayout",
    extResources: [],
    subResources: [],
    properties,
  };
}

// ---------------------------------------------------------------------------
// GradientTexture2D resource
// ---------------------------------------------------------------------------

export interface GradientTextureConfig {
  colors: string[];
  width?: number;
  height?: number;
  fillFrom?: string;
  fillTo?: string;
}

export function generateGradientTexture(
  config: GradientTextureConfig,
): ResourceDocument {
  const subResources = [
    {
      id: "Gradient_main",
      type: "Gradient",
      properties: {
        colors: `PackedColorArray(${config.colors.join(", ")})`,
      },
    },
  ];

  const properties: Record<string, string> = {
    gradient: 'SubResource("Gradient_main")',
  };

  if (config.width !== undefined) properties.width = String(config.width);
  if (config.height !== undefined) properties.height = String(config.height);
  if (config.fillFrom) properties.fill_from = config.fillFrom;
  if (config.fillTo) properties.fill_to = config.fillTo;

  return {
    type: "GradientTexture2D",
    extResources: [],
    subResources,
    properties,
  };
}
