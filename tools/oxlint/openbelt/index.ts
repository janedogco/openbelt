import { defineRule, eslintCompatPlugin } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

/** `<object>.<property>` with a plain, not computed, property name. */
const isMember = (node: ESTree.Node, object: string | undefined, property: string) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  node.property.type === "Identifier" &&
  node.property.name === property &&
  (object === undefined || (node.object.type === "Identifier" && node.object.name === object))

/**
 * Ban an S3 upload with a Bun.file body (`client.write(key, Bun.file(path))`, `s3file.write(Bun.file(path))`). On Bun 1.4 its
 * multipart upload never finishes on some sizes: the nightly backup and the journal uploader both hung on it.
 */
const noBunFileS3Write = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow S3 uploads with a Bun.file body; they hang on some sizes." },
    messages: {
      bunFileWrite:
        "An S3 write with a Bun.file body hangs on some sizes (Bun 1.4 multipart). Send a presigned PUT with `body: file.stream()` and a content-length header, as journal-upload.ts's putFile does, or pass bytes.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        // Bun.write(dest, Bun.file(src)) is a local copy, not an upload.
        if (!isMember(node.callee, undefined, "write") || isMember(node.callee, "Bun", "write"))
          return

        const body = node.arguments.find(
          (a) => a.type === "CallExpression" && isMember(a.callee, "Bun", "file"),
        )

        if (body !== undefined) context.report({ node, messageId: "bunFileWrite" })
      },
    }
  },
})

export default eslintCompatPlugin({
  meta: { name: "openbelt" },
  rules: { "no-bun-file-s3-write": noBunFileS3Write },
})
