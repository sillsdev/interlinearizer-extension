/// <reference types="jest" />

import { Canon } from '@sillsdev/scripture';
import canonBookIds from '../../utils/canon-book-ids.json';

describe('canon-book-ids.json', () => {
  it('lists the book codes of the canon in canonical order', () => {
    expect(canonBookIds).toStrictEqual(Canon.allBookIds);
  });
});
