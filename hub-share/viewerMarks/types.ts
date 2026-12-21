import type { CommentBox } from './comment';
import type { PagePoint, PageShape, ShapeType } from './geometry';
import type { Toolbar, ToolName } from './toolbar';

export type MarksSetting = 'hidden' | 'read' | 'write';

export interface ListedMark {
  source: 'owner' | 'external';
  email: string | null;
  number: number | null;
  frame: number;
  shape: PageShape;
  comment: string;
}

export interface ShownMark extends ListedMark {
  key: string;
  badge: number;
  mine: boolean;
}

export type LoadState = 'loading' | 'ready' | 'failed';

export interface ElementReport {
  selector: string | null;
  snippet: string | null;
}

export interface Stroke {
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

export interface LayerElements {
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
}

export interface LayerState {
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

export interface LayerActions {
  render: () => void;
  selectMark: (key: string) => void;
  goToFrame: (frame: number) => void;
  reload: () => void;
}

export interface LayerLimits {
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
