/// <reference types="jest" />

import { readFileSync } from 'fs';
import path from 'path';
import { HOST_READY_LINE } from '../../services/csharpHostReady';

describe('HOST_READY_LINE', () => {
  it("is the line that the host's Program.cs writes once it is ready", () => {
    const program = readFileSync(
      path.resolve(__dirname, '../../../c-sharp/InterlinearizerHost/Program.cs'),
      'utf8',
    );

    expect(program).toContain(`Console.WriteLine("${HOST_READY_LINE}");`);
  });
});
