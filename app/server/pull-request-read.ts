// One reading of a pull request for Babysit (ADR-156) and Factory (ADR-158): checks, review threads and reviews, every page
// of each, and which review text a task may be given (ADR-176).
import { createHash } from 'node:crypto'
import type { Thread } from './factory/gates'

const QUERY = `query($o:String!,$n:String!,$p:Int!,$c:String,$t:String){repository(owner:$o,name:$n){pullRequest(number:$p){state headRefOid headRefName baseRefName isDraft mergeable createdAt title reviewDecision mergeCommit{oid}
latestOpinionatedReviews(first:100){nodes{id state body authorAssociation author{__typename login}}}
commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{databaseId name startedAt completedAt status conclusion checkSuite{app{slug}}} ... on StatusContext{context state}}}}}}}
reviewThreads(first:100,after:$t){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated path line originalLine comments(first:20){totalCount pageInfo{hasNextPage} nodes{authorAssociation author{__typename login} body}}}}}}}`
const PAGES = 10

const rollup = (p: any) => p?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts

/** The answer to QUERY with every page of checks and threads in it. A page that was not read, or was read after a push, leaves `hasNextPage` set. */
export async function readPages(ask: (args: string[]) => Promise<any>, owner: string, name: string, number: number | string): Promise<any> {
  const page = (c?: string, t?: string) => ask(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `o=${owner}`, '-f', `n=${name}`, '-F', `p=${number}`, ...(c ? ['-f', `c=${c}`] : []), ...(t ? ['-f', `t=${t}`] : [])])
  const data = await page()
  const all = data?.data?.repository?.pullRequest
  for (let n = 1; n < PAGES; n++) {
    const checks = rollup(all), threads = all?.reviewThreads
    const c = checks?.pageInfo?.hasNextPage ? checks.pageInfo.endCursor : undefined
    const t = threads?.pageInfo?.hasNextPage ? threads.pageInfo.endCursor : undefined
    if (!c && !t) break
    const next = (await page(c, t))?.data?.repository?.pullRequest
    if (!next || next.headRefOid !== all.headRefOid) break
    for (const [cursor, into, from] of [[c, checks, rollup(next)], [t, threads, next.reviewThreads]] as const) {
      if (!cursor || !from) continue
      into.nodes.push(...(from.nodes ?? []))
      into.pageInfo = from.pageInfo
    }
  }
  return data
}

/** Whether checks or threads were left unread. */
export const unread = (p: any): boolean => !!(rollup(p)?.pageInfo?.hasNextPage || p.reviewThreads?.pageInfo?.hasNextPage)
export const checkNodes = (p: any): any[] => rollup(p)?.nodes ?? []

const isBot = (c: any) => c?.author?.__typename === 'Bot'
/** Anyone may comment on a public repository, and a task may run commands without a card: only these people's words reach one. */
const mayBeRead = (c: any) => isBot(c) || ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c?.authorAssociation)

export interface ReviewThread extends Thread { isOutdated: boolean; /** Comments in it, also those not read. */ count: number }
export function threadsOf(p: any): ReviewThread[] {
  return (p.reviewThreads?.nodes ?? []).map((t: any): ReviewThread => {
    const all = (t.comments?.nodes ?? []) as any[]
    const comments = all.map((c) => ({ author: String(c.author?.login ?? 'someone'), body: String(c.body ?? '') }))
    return { id: t.id, key: `${t.id}:${createHash('sha256').update(JSON.stringify(comments)).digest('hex').slice(0, 12)}`, isResolved: !!t.isResolved, isOutdated: !!t.isOutdated, path: String(t.path ?? ''), line: t.line ?? t.originalLine ?? null, comments,
      count: t.comments?.totalCount ?? all.length,
      bot: all.length > 0 && !t.comments.pageInfo?.hasNextPage && all.every(isBot),
      trusted: all.length > 0 && all.every(mayBeRead) }
  })
}

/** `asks`: the reviewers whose last word is "Request changes". `approvals`: those whose last word is an approval. */
export interface Reviews { decision: string | null; asks: { id: string; author: string; body: string; trusted: boolean }[]; approvals: string[] }
export function reviewsOf(p: any): Reviews {
  const all = (p.latestOpinionatedReviews?.nodes ?? []) as any[]
  const who = (r: any) => String(r.author?.login ?? 'someone')
  return {
    decision: p.reviewDecision ?? null,
    asks: all.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => ({ id: String(r.id ?? who(r)), author: who(r), body: String(r.body ?? ''), trusted: mayBeRead(r) })),
    approvals: all.filter((r) => r.state === 'APPROVED').map(who),
  }
}

/** Review text is written by others: it cannot close its own tag. */
export const quoted = (s: string, max: number) => s.slice(0, max).replace(/<(?=\/?(?:thread|review))/gi, '‹')
/** Characters of review text one turn is given, shared between its threads and then between a thread's comments. */
export const SHOWN = 10_000
/** More open threads than this are too many for one turn. */
export const MAX_THREADS = 10
/** A thread as a task reads it. `whole` is false when any of it was cut off: the app then resolves nothing by itself. */
export function shown(t: Pick<Thread, 'path' | 'line' | 'comments'>, n: number, of: number): { block: string; whole: boolean } {
  const share = Math.floor(SHOWN / of / Math.max(t.comments.length, 1))
  return {
    block: `<thread n="${n}" path="${quoted(t.path, 200).replace(/["\r\n<>]/g, ' ')}" line="${t.line ?? '?'}">\n${t.comments.map((c) => `${c.author}: ${quoted(c.body, share)}`).join('\n')}\n</thread>`,
    whole: t.comments.every((c) => c.body.length <= share),
  }
}
