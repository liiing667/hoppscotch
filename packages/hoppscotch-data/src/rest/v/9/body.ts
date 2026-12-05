import { z } from "zod"

export const FormDataFileReference = z.object({
  name: z.string(),
  path: z.string().optional(),
})

export type FormDataFileReference = z.infer<typeof FormDataFileReference>

export const FormDataKeyValue = z
  .object({
    key: z.string(),
    active: z.boolean(),
    contentType: z.string().optional().catch(undefined),
    // Imported collections cannot carry the local File/Blob selected in the
    // source application. Keep enough metadata to render a recoverable
    // placeholder until the user picks the matching file in Hoppscotch.
    fileName: z.string().optional(),
    filePath: z.string().optional(),
    fileReferences: z.array(FormDataFileReference).optional(),
  })
  .and(
    z.union([
      z.object({
        isFile: z.literal(true),
        value: z.array(z.instanceof(Blob).nullable()).catch([]),
      }),
      z.object({
        isFile: z.literal(false),
        value: z.string(),
      }),
    ])
  )
  .transform((data) => {
    // Sample use case about restoring the `value` field in an empty state during page reload
    // for files chosen in the previous attempt
    if (data.isFile && Array.isArray(data.value) && data.value.length === 0) {
      const references =
        data.fileReferences ??
        (data.fileName
          ? [
              {
                name: data.fileName,
                ...(data.filePath ? { path: data.filePath } : {}),
              },
            ]
          : [{ name: data.key || "file" }])

      return {
        ...data,
        fileReferences: references,
      }
    }

    return data
  })

export type FormDataKeyValue = z.infer<typeof FormDataKeyValue>

export const isResolvedFormDataFile = (entry: FormDataKeyValue): boolean =>
  entry.isFile &&
  Array.isArray(entry.value) &&
  entry.value.some((value) => value instanceof Blob)

export const isUnresolvedFormDataFileEntry = (
  entry: unknown
): entry is FormDataKeyValue => {
  if (!entry || typeof entry !== "object") return false

  const candidate = entry as Partial<FormDataKeyValue> & {
    isFile?: unknown
    value?: unknown
  }

  return (
    candidate.isFile === true &&
    !(
      Array.isArray(candidate.value) &&
      candidate.value.some((value) => value instanceof Blob)
    )
  )
}

export const getFormDataFileReferences = (
  entry: FormDataKeyValue
): FormDataFileReference[] => {
  if (!entry.isFile) return []

  if (isResolvedFormDataFile(entry)) {
    return (entry.value as Array<Blob | null>).filter(
      (value): value is Blob => value instanceof Blob
    ).map((file) => ({
      name: file instanceof File ? file.name : "file",
    }))
  }

  if (entry.fileReferences && entry.fileReferences.length > 0) {
    return entry.fileReferences
  }

  if (entry.fileName) {
    return [
      {
        name: entry.fileName,
        ...(entry.filePath ? { path: entry.filePath } : {}),
      },
    ]
  }

  return [{ name: entry.key || "file" }]
}

export const createImportedFormDataFileEntry = (input: {
  key: string
  active?: boolean
  contentType?: string
  references: FormDataFileReference[]
}): FormDataKeyValue => {
  const references = input.references.filter((reference) => reference.name)
  const primary = references[0]

  return {
    key: input.key,
    active: input.active ?? true,
    contentType: input.contentType,
    isFile: true,
    value: [],
    fileName: primary?.name ?? (input.key || "file"),
    filePath: primary?.path,
    fileReferences: references.length > 0 ? references : undefined,
  } as FormDataKeyValue
}

export const HoppRESTReqBody = z.union([
  z.object({
    contentType: z.literal(null),
    body: z.literal(null).catch(null),
  }),
  z.object({
    contentType: z.literal("multipart/form-data"),
    body: z.array(FormDataKeyValue).catch([]),
    showIndividualContentType: z.boolean().optional().catch(false),
  }),
  z.object({
    contentType: z.literal("application/octet-stream"),
    body: z.instanceof(File).nullable().catch(null),
  }),
  z.object({
    contentType: z.union([
      z.literal("application/json"),
      z.literal("application/ld+json"),
      z.literal("application/hal+json"),
      z.literal("application/vnd.api+json"),
      z.literal("application/xml"),
      z.literal("text/xml"),
      z.literal("application/x-www-form-urlencoded"),
      z.literal("binary"),
      z.literal("text/html"),
      z.literal("text/plain"),
    ]),
    body: z.string().catch(""),
  }),
])

export type HoppRESTReqBody = z.infer<typeof HoppRESTReqBody>
