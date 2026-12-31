import { expect, test } from 'bun:test';

import { describeElement } from './describeElement';

const build = (html: string): Document => {
  document.body.innerHTML = html;
  return document;
};

test('High: names an element by its nearest unique id (bug: a mark points at "div" and the agent cannot tell which element was meant)', () => {
  build('<section id="faq"><div><h4>Questions</h4></div></section>');
  const heading = document.querySelector('h4');
  expect(describeElement(heading as Element)).toEqual({
    selector: '#faq > div > h4',
    snippet: 'Questions',
  });
});

test('tells same-tag siblings apart and keeps two classes', () => {
  build(
    '<ul class="plans big extra"><li class="plan">One</li><li class="plan">  Two  \n words </li></ul>',
  );
  const second = document.querySelectorAll('li')[1];
  const described = describeElement(second as Element);
  expect(described.selector).toBe('body > ul.plans.big > li.plan:nth-of-type(2)');
  expect(described.snippet).toBe('Two words');
});

test('cuts the snippet to 200 characters and ignores an unsafe id', () => {
  build(`<p id="1bad id">${'word '.repeat(80)}</p>`);
  const described = describeElement(document.querySelector('p') as Element);
  expect(described.snippet.length).toBe(200);
  expect(described.selector).toBe('body > p');
});

test("High: stops at the given root so the page around the artifact is not named (bug: a Markdown artifact's mark named the hub's own layout divs as its element)", () => {
  build('<main class="hub"><div id="artifact"><p>First</p><p>Second</p></div></main>');
  const root = document.querySelector('#artifact') as Element;
  const second = document.querySelectorAll('p')[1];
  expect(describeElement(second as Element, root).selector).toBe('p:nth-of-type(2)');
});
