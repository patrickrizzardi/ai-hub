import type { CommentBox } from './comment';
import type { PagePoint, PageShape, ShapeType } from './geometry';
import type { ListedMark, MarksSetting } from './listParse';
import type { Toolbar, ToolName } from './toolbar';

export type { MarksSetting };

export interface ShownMark extends ListedMark {
  key: string;
  badge: number;
  mine: boolean;
}

export type LoadState = 'loading' | 'ready' | 'failed';

export interface ElementReport {
  selector: string | null;
  snippet: string | null;
  anchor: PagePoint | null;
}

interface Stroke {
  type: ShapeType;
  points: Array<PagePoint>;
}

export interface LayerDraft {
  frame: number;
  shape: PageShape;
  badge: number;
  box: CommentBox;
  element: ElementReport | null;
  saving: boolean;
}

interface LayerElements {
  stage: HTMLElement;
  framesBox: HTMLElement;
  ink: SVGSVGElement;
  panel: HTMLElement;
  toolsRow: HTMLElement;
  who: HTMLElement;
  toggle: HTMLButtonElement;
  toggleCount: HTMLElement;
}

export interface LayerFrames {
  iframes: Array<HTMLIFrameElement>;
  drawable: Array<boolean>;
  tabLinks: Array<HTMLAnchorElement>;
  names: Array<string>;
  scrolls: Array<PagePoint>;
  anchors: Array<Map<number, PagePoint>>;
  reported: Array<boolean>;
}

interface LayerState {
  setting: MarksSetting;
  marksOn: boolean;
  tool: ToolName;
  listed: Array<ListedMark>;
  load: LoadState;
  selectedKey: string | null;
  savedKey: string | null;
  savedTimer: number;
  removed: boolean;
  draft: LayerDraft | null;
  stroke: Stroke | null;
  nextRequest: number;
  toolbar: Toolbar | null;
}

interface LayerActions {
  render: () => void;
  selectMark: (key: string) => void;
  goToFrame: (frame: number) => void;
  reload: () => void;
}

interface LayerLimits {
  nativeWidth: number;
  nativeHeight: number;
  pointsMax: number;
  strokeStep: number;
  savedShownMs: number;
  elementWaitMs: number;
  scrollMarginX: number;
  scrollMarginY: number;
  popoverWidth: number;
}

export interface LayerContext {
  elements: LayerElements;
  frames: LayerFrames;
  state: LayerState;
  actions: LayerActions;
  limits: LayerLimits;
  marksAddress: string;
  myEmail: string;
  version: number;
  viewOnlyNodes: Array<Node>;
  waiting: Map<number, (report: ElementReport | null) => void>;
}
