// Compares two xcodebuild test runs and writes a job summary.
//
//   node compare.mjs <title> <before> <after> [--added a,b] [--fails-before a,b]
//
// <before> and <after> are .xcresult bundles, or JSON files in the format of
// "xcresulttool get test-results tests".
//   --added         test functions the change adds. All of them must pass in <after>.
//   --fails-before  test functions that must fail in <before>.
// Exits with 1 if that isn't so, if no tests ran, or if a test fails only in <after>.

import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"

const [title, beforePath, afterPath, ...rest] = process.argv.slice(2)
const list = (flag) => {
  const index = rest.indexOf(flag)
  return index < 0 ? [] : (rest[index + 1] ?? "").split(",").filter(Boolean)
}

function read(path) {
  if (!existsSync(path)) return []
  const json = path.endsWith(".json")
    ? readFileSync(path, "utf8")
    : execFileSync("xcrun", ["xcresulttool", "get", "test-results", "tests", "--path", path, "--compact"],
        { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 })
  const cases = []
  const visit = (node) => {
    if (node.nodeType === "Test Case") {
      const messages = []
      const collect = (child) => {
        if (child.nodeType === "Failure Message") messages.push(child.name)
        for (const next of child.children ?? []) collect(next)
      }
      collect(node)
      cases.push({ id: node.nodeIdentifier ?? node.name, name: node.name, result: node.result, messages })
    } else {
      for (const child of node.children ?? []) visit(child)
    }
  }
  for (const node of JSON.parse(json).testNodes ?? []) visit(node)
  return cases
}

const before = read(beforePath)
const after = read(afterPath)
const lines = [`### ${title}`, "", "| | Tests | Passed | Failed | Skipped | Expected failures |", "|---|---:|---:|---:|---:|---:|"]
const count = (cases, result) => cases.filter((test) => test.result === result).length
for (const [label, cases] of [["Before", before], ["After", after]]) {
  lines.push(`| ${label} | ${cases.length} | ${count(cases, "Passed")} | ${count(cases, "Failed")} | ${count(cases, "Skipped")} | ${count(cases, "Expected Failure")} |`)
}

const problems = []
for (const [label, cases] of [["before", before], ["after", after]]) {
  if (cases.every((test) => test.result === "Skipped")) problems.push(`No tests ran ${label} the change.`)
}

const failed = (cases) => cases.filter((test) => test.result === "Failed")
const show = (heading, cases) => {
  if (!cases.length) return
  lines.push("", `${heading}:`, "")
  for (const test of cases) {
    lines.push(`- \`${test.id}\` ${test.name}`)
    for (const message of test.messages.slice(0, 3)) lines.push(`  - ${message.replace(/\s+/g, " ").slice(0, 400)}`)
  }
}
show("Failed before the change", failed(before))
show("Failed after the change", failed(after))
const skippedIds = new Set(after.filter((test) => test.result === "Skipped").map((test) => test.id))
if (skippedIds.size) lines.push("", `Skipped after the change: ${[...skippedIds].map((id) => `\`${id}\``).join(", ")}`)

const failedBefore = new Set(failed(before).map((test) => test.id))
const onlyAfter = failed(after).filter((test) => !failedBefore.has(test.id))
if (onlyAfter.length) problems.push(`Failed only after the change: ${onlyAfter.map((test) => test.id).join(", ")}`)

const find = (cases, name) => cases.filter((test) => test.id.split("/").pop().split("(")[0] === name)
for (const name of list("--added")) {
  const found = find(after, name)
  if (!found.length || found.some((test) => test.result !== "Passed")) problems.push(`The added test ${name} did not pass after the change.`)
}
for (const name of list("--fails-before")) {
  const found = find(before, name)
  if (!found.length || found.some((test) => test.result !== "Failed")) problems.push(`${name} was expected to fail before the change, but did not.`)
}

lines.push("", problems.length ? problems.map((problem) => `- **${problem}**`).join("\n") : "Everything is as expected.", "")
const text = lines.join("\n")
console.log(text)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n")
process.exit(problems.length ? 1 : 0)
