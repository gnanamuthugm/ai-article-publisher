import { NextRequest, NextResponse } from 'next/server'
import fs from 'fs'
import path from 'path'

const COMMENTS_DIR = path.join(process.cwd(), 'data', 'comments')

interface Comment {
  id: string
  likes: number
  replies?: Comment[]
}

interface CommentsData {
  comments: Comment[]
  lastUpdated: string
}

function isComment(value: unknown): value is Comment {
  if (typeof value !== 'object' || value === null) return false
  const comment = value as Record<string, unknown>
  return (
    typeof comment.id === 'string' &&
    typeof comment.likes === 'number' &&
    (comment.replies === undefined ||
      (Array.isArray(comment.replies) && comment.replies.every(isComment)))
  )
}

function isCommentsData(value: unknown): value is CommentsData {
  if (typeof value !== 'object' || value === null) return false
  const data = value as Record<string, unknown>
  return (
    typeof data.lastUpdated === 'string' &&
    Array.isArray(data.comments) &&
    data.comments.every(isComment)
  )
}

// Like a comment
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; commentId: string }> }
) {
  try {
    const { slug, commentId } = await params
    const commentsFile = path.join(COMMENTS_DIR, `${slug}.json`)

    if (!fs.existsSync(commentsFile)) {
      return NextResponse.json(
        { error: 'Comments not found' },
        { status: 404 }
      )
    }

    const parsed: unknown = JSON.parse(fs.readFileSync(commentsFile, 'utf8'))
    if (!isCommentsData(parsed)) {
      throw new Error('Comments file has an invalid format')
    }
    const data = parsed
    
    // Find and update the comment
    const updateCommentLikes = (comments: Comment[]): boolean => {
      for (const comment of comments) {
        if (comment.id === commentId) {
          comment.likes += 1
          return true
        }
        if (comment.replies && comment.replies.length > 0) {
          if (updateCommentLikes(comment.replies)) {
            return true
          }
        }
      }
      return false
    }

    const updated = updateCommentLikes(data.comments)

    if (!updated) {
      return NextResponse.json(
        { error: 'Comment not found' },
        { status: 404 }
      )
    }

    data.lastUpdated = new Date().toISOString()
    fs.writeFileSync(commentsFile, JSON.stringify(data, null, 2))

    return NextResponse.json({ success: true, likes: 'updated' })
  } catch (error) {
    console.error('Error liking comment:', error)
    return NextResponse.json(
      { error: 'Failed to like comment' },
      { status: 500 }
    )
  }
}
