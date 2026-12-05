import {
  FormDataKeyValue,
  HoppCollection,
  HoppRESTRequest,
  getFormDataFileReferences,
  isUnresolvedFormDataFileEntry,
} from "@hoppscotch/data"

export const UNRESOLVED_MULTIPART_FILE_ERROR =
  "UNRESOLVED_MULTIPART_FILES" as const

export type UnresolvedMultipartFile = {
  fieldKey: string
  fileName: string
  sourcePath?: string
  contentType?: string
  entry: FormDataKeyValue
}

export type CollectionUnresolvedMultipartFile = UnresolvedMultipartFile & {
  collectionName: string
  folderPath: string[]
  requestName: string
}

const isActiveSendableEntry = (entry: FormDataKeyValue): boolean =>
  entry.active !== false && entry.key.trim() !== ""

export const collectUnresolvedMultipartFiles = (
  request: HoppRESTRequest
): UnresolvedMultipartFile[] => {
  if (request.body.contentType !== "multipart/form-data") return []

  const entries = Array.isArray(request.body.body) ? request.body.body : []
  const files: UnresolvedMultipartFile[] = []

  entries.forEach((entry) => {
    if (
      !isActiveSendableEntry(entry) ||
      !isUnresolvedFormDataFileEntry(entry)
    ) {
      return
    }

    const references = getFormDataFileReferences(entry)

    references.forEach((reference) => {
      files.push({
        fieldKey: entry.key,
        fileName: reference.name,
        sourcePath: reference.path,
        contentType: entry.contentType,
        entry,
      })
    })
  })

  return files
}

export const collectUnresolvedMultipartFilesInCollections = (
  collections: HoppCollection[] | null | undefined
): CollectionUnresolvedMultipartFile[] => {
  const result: CollectionUnresolvedMultipartFile[] = []

  const walkCollection = (
    collection: HoppCollection,
    folderPath: string[],
    collectionName: string = collection.name
  ) => {
    collection.requests.forEach((request) => {
      const files = collectUnresolvedMultipartFiles(request as HoppRESTRequest)

      files.forEach((file) => {
        result.push({
          ...file,
          collectionName,
          folderPath: [...folderPath],
          requestName: request.name,
        })
      })
    })

    collection.folders.forEach((folder) => {
      walkCollection(folder, [...folderPath, folder.name], collectionName)
    })
  }

  collections?.forEach((collection) => walkCollection(collection, []))

  return result
}

export class UnresolvedMultipartFileError extends Error {
  readonly code = UNRESOLVED_MULTIPART_FILE_ERROR
  readonly files: UnresolvedMultipartFile[]

  constructor(files: UnresolvedMultipartFile[]) {
    const names = files
      .map((file) => `${file.fieldKey} (${file.fileName})`)
      .join(", ")

    super(
      `Cannot send multipart request because the local file${
        files.length === 1 ? "" : "s"
      } for ${names} ${files.length === 1 ? "is" : "are"} not available. ` +
        "Choose the original file in the request editor and try again."
    )
    this.name = "UnresolvedMultipartFileError"
    this.files = files
  }
}

export const getUnresolvedMultipartFileError = (
  request: HoppRESTRequest
): UnresolvedMultipartFileError | null => {
  const files = collectUnresolvedMultipartFiles(request)
  return files.length > 0 ? new UnresolvedMultipartFileError(files) : null
}

export const isUnresolvedMultipartFileError = (
  error: unknown
): error is UnresolvedMultipartFileError =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === UNRESOLVED_MULTIPART_FILE_ERROR
