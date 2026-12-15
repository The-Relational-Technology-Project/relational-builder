/**
 * Repo norms: what a relational tech repository carries, written for a
 * builder's own AI tool to apply to the repo it is already sitting in.
 *
 * The Builder does all of this for a project on export and on connect
 * (project/export.ts, project/repo-readme.ts, project/place.ts,
 * project/mcp-config.ts). A builder in Claude Code or Cursor has none of
 * that machinery, so the norms travel as a document instead: the RT MCP
 * server reads it as /knowledge/builder-repo-norms.md and its
 * get-repo-norms tool hands it over, with the room's studio filled in.
 *
 * No imports here: scripts/export-builder-knowledge.mjs bundles this file
 * without the app's path aliases. repo-norms.test.ts holds the manifest
 * example to what generateManifest actually writes.
 */

/** The manifest a repo with no history in the Builder should end up with */
export const REPO_NORMS_MANIFEST_EXAMPLE = `# .reltech.yml — see github.com/The-Relational-Technology-Project/watcher
version: 2

project:
  name: "Fog Line Phone Tree"
  description: "A phone tree for the blocks around 46th and Moraga, so a neighbor without the internet still hears about the street closure."

lineage:
  remixed_from: "Neighborhood Phone Tree"
  remixed_from_url: "https://github.com/someone/phone-tree"
  grown_from_prompt: "A phone tree for one block"
  studio: "your-studio-slug"
  studio_name: "Your Studio"
  note: "Built at the Sunset Build-a-thon with Claude Code, from the commons recipe above."

tags:
  - community-tool

watch:
  branches: ["main"]
  signals: ["releases", "prs", "commits"]
  threshold: "minor"

preferences:
  summarize_commits: true
  public_link: true
`;

export const REPO_NORMS_MD = `# Repo norms for relational tech

What a repository for a neighborhood tool carries, so the next person (a neighbor, another neighborhood, a steward) can tell what it is, who it is for, where it came from, and how to grow their own. Relational Builder writes all of this for projects made in it. If you are building with your own AI tool, ask it to bring the repo up to these norms. Each one is small, and none needs an account anywhere.

Apply them to the repo as it is. Read what exists first, change only what is missing, and show the builder each file before writing it. Skip anything they say no to.

## 1. A README a neighbor can read

In this order, in the builder's own words:

- **What it is and who it is for**, in one or two sentences that name the place. "A tool lending shelf for the blocks around Palmer Square", not "a community resource platform".
- **Who keeps it.** A first name or a group, and one way to reach them if they want to be reached. A tool with a visible keeper gets used; an anonymous one gets abandoned.
- **How to run it**, in the fewest steps that are true.
- **Where it came from.** Every commons item, prompt seed, studio shelf item, or other repo this drew on, by name, with a link. Credit is how remixing stays a relationship.
- **How to make your own.** One paragraph for a builder in another neighborhood: what to change (the place, the names, the look) and what to keep (the relational core).

No badges wall, no feature list longer than the tool.

## 2. \`.reltech.yml\` at the root

The manifest the relational tech network reads. It says what the project is and keeps the chain of credit unbroken. Write only the lines that are true; leave out the rest.

\`\`\`yaml
${REPO_NORMS_MANIFEST_EXAMPLE}\`\`\`

- \`project.description\` is the README's first sentence.
- \`lineage\` holds what the build grew from: \`remixed_from\` (and \`remixed_from_url\`) for a commons item or another repo, \`grown_from_prompt\` for a prompt seed, \`studio\` and \`studio_name\` when it was built inside a studio or at one of its build days. \`note\` is one plain sentence on how it came to be. Leave the whole block out if the build started from nothing.
- \`watch\` and \`preferences\` are how the network's update feed reads the repo. The defaults above are right for almost everyone. Set \`public_link: false\` to be listed without a link.
- A \`place:\` block (label, lat, lng) puts the project on the public map of place-based software. Add it only when the builder asks to be on that map. A solo builder's place is often their home: round it to the neighborhood, never a street address.

## 3. An open license

Relational tech spreads by being remixed from place to place, and that needs a license that says so. If the repo has none, propose MIT (or AGPL-3.0 when the builder wants changes to stay open) and add \`LICENSE\` once they choose. Never pick for them. If the build remixed something, keep that project's license terms and notices.

## 4. Nothing in the repo that belongs to a person

- No keys, tokens, or passwords. Configuration goes in \`.env\` (ignored) with a committed \`.env.example\` that names each variable and holds no values.
- No real neighbors' names, phone numbers, addresses, or messages in seed data or fixtures. Seed with a handful of obviously made-up records, and say so in the README.
- Photos of people only when those people said yes.

## 5. Findable, if the builder wants to be found

All opt-in, each one separately:

- **The network feed.** On GitHub, the \`relational-tech\` topic lists the repo on updates.relationaltechproject.org, read from \`.reltech.yml\`.
- **A wall.** A card on a build day's wall, a studio's shelf, or the open wall, through the Relational Tech MCP server's \`share-build\` and \`offer-to-studio\`. A card carries a way to reach the builder only if they offer one.
- **The commons.** If another neighborhood could learn from it, \`suggest-contribution\` shapes it for the steward queue.
- **Reachable by other builders.** A \`connect:\` block in \`.reltech.yml\` is the one thing that lists a person as someone to contact. Without it the network only ever links to the repo. With it, the project's entry on updates.relationaltechproject.org says so, and \`find-builders\` gives the contact to a builder who asks who else is doing this:

\`\`\`yaml
connect:
  reach: "you@example.org"   # an email or a link. It will be public.
  name: "A first name or a group"
  about: "What you are glad to hear about, in a sentence"
  open_to: ["questions", "remixes", "visits"]
\`\`\`

  Ask the builder before writing it, and read the \`reach\` back to them: the file is public, so the address is too. Nothing is sent to them by the network and nothing relays messages; people write directly. Deleting the block takes the listing down at the next scan (twice a day).

## 6. \`.mcp.json\`, so the next tool starts from the same ground

\`\`\`json
{
  "mcpServers": {
    "relational-tech": { "type": "http", "url": "https://mcp.relationaltechproject.org/mcp" }
  }
}
\`\`\`

Whoever clones the repo and opens it in an MCP-aware tool is offered the commons, these norms, and the principles the build was made by. If the build belongs to a studio or a build day, use that room's address (\`/s/<key>/mcp\`) only when the key is meant to be public: a room key in a public repo is a key anyone can use.

## What good looks like

A stranger from another neighborhood lands on the repo and within a minute knows: what this is, where it lives, who keeps it, what it grew from, and that they are welcome to grow their own.
`;
