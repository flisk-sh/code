import { describe, expect, test } from 'bun:test'
import { TEST_SKIP, needsPerson } from './gates'

describe('test files and skip markers beyond JS and Swift (issue 283)', () => {
  test.each(['foo_test.go', 'test_users.py', 'users_test.py', 'spec/foo_spec.rb', 'src/Foo.Tests/FooTests.cs', 'src/test/java/FooTest.java', 'tests/test_users.py', 'src/foo.test.ts', 'Tests/FooTests.swift'])('%s is a test file: removed lines wait for the person', (path) => {
    expect(needsPerson([{ status: 'M', path, removed: 40, skips: 0 }], [path], [])[0]).toContain('existing test lines')
  })

  test.each([
    '+it.skip("a", () => {})', '+@pytest.mark.skip(reason="x")', '+    pytest.skip("later")', '+\tt.Skip("later")', '+@Disabled', '+@Ignore', '+xit("a", f)', '+xdescribe("a", f)', '+xtest("a", f)', '+  skip "later"', '+[Fact(Skip = "x")]', '+    try XCTSkip("x")',
  ])('the added line %s counts as a skipped test', (line) => {
    expect(TEST_SKIP.test(line)).toBe(true)
  })

  test.each(['+it("a", () => {})', '+func TestA(t *testing.T) {', '-it.skip("a")', '+const skipped = 1', '+  expect(a).toBe(1)'])('the line %s is not a skip', (line) => {
    expect(TEST_SKIP.test(line)).toBe(false)
  })
})
