import { describeElement, installFrameReporter, locateElement } from './frameReporter';

installFrameReporter(describeElement, locateElement);
