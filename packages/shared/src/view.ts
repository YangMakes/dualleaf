import type { AlignmentGroup } from "./index";
export const members = (g: AlignmentGroup) => [
  ...g.enBlockIds,
  ...g.zhBlockIds,
];
export const pending = (g: AlignmentGroup) =>
  g.contentStatus !== "unchanged" ||
  g.structureFlags.length > 0 ||
  g.alignmentStatus === "ambiguous" ||
  g.alignmentStatus === "unpaired";
