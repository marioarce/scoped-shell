import { describe, expect, it } from 'vitest';
import { formatCommand, tokenize, TokenizeError } from '../src/tokenize.js';

describe('tokenize', () => {
  it('splits on whitespace', () => {
    expect(tokenize('dotnet  build\t-c Release')).toEqual(['dotnet', 'build', '-c', 'Release']);
  });

  it('handles single and double quotes', () => {
    expect(tokenize(`git commit -m "fix: a 'quoted' bug"`)).toEqual([
      'git',
      'commit',
      '-m',
      "fix: a 'quoted' bug",
    ]);
    expect(tokenize(`echo 'a "b" c'`)).toEqual(['echo', 'a "b" c']);
    expect(tokenize(`echo ""`)).toEqual(['echo', '']);
    expect(tokenize(`echo a"b c"d`)).toEqual(['echo', 'ab cd']);
  });

  it('handles backslash escapes in POSIX mode', () => {
    expect(tokenize('ls my\\ file', { posix: true })).toEqual(['ls', 'my file']);
    expect(tokenize('echo "a \\"b\\""', { posix: true })).toEqual(['echo', 'a "b"']);
  });

  it('keeps backslashes literally in Windows mode', () => {
    expect(tokenize('type C:\\Users\\me\\file.txt', { posix: false })).toEqual([
      'type',
      'C:\\Users\\me\\file.txt',
    ]);
  });

  it.each([
    ['ls; rm -rf /'],
    ['ls && whoami'],
    ['ls || whoami'],
    ['cat a | grep b'],
    ['echo a > b'],
    ['sort < a'],
    ['sleep 10 &'],
    ['echo `whoami`'],
    ['echo $(whoami)'],
    ['echo ${HOME}'],
    ['ls\nwhoami'],
  ])('rejects shell operators: %s', (input) => {
    expect(() => tokenize(input, { posix: true })).toThrow(TokenizeError);
  });

  it('allows shell characters inside quotes', () => {
    expect(tokenize(`grep "a|b;c" file`)).toEqual(['grep', 'a|b;c', 'file']);
    expect(tokenize(`echo '$(whoami)'`)).toEqual(['echo', '$(whoami)']);
  });

  it('rejects unterminated quotes', () => {
    expect(() => tokenize('echo "abc')).toThrow(/unterminated double quote/);
    expect(() => tokenize("echo 'abc")).toThrow(/unterminated single quote/);
  });
});

describe('formatCommand', () => {
  it.each([
    [['dotnet', 'build']],
    [['echo', 'hello world']],
    [['echo', "it's"]],
    [['echo', `it's "quoted"`]],
    [['rm', '*']],
    [['echo', '']],
    [['ls', 'a\\b']],
  ])('round-trips %j', (argv) => {
    expect(tokenize(formatCommand(argv, { posix: true }), { posix: true })).toEqual(argv);
  });
});
