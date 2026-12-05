import { describe, expect, it } from "vitest"
import { FormDataKeyValue } from "@hoppscotch/data"
import type { HoppCollection, HoppRESTRequest } from "@hoppscotch/data"
import {
  collectUnresolvedMultipartFiles,
  collectUnresolvedMultipartFilesInCollections,
  getUnresolvedMultipartFileError,
  isUnresolvedMultipartFileError,
} from "../multipartFiles"

const makeRequest = (body: unknown): HoppRESTRequest =>
  ({
    name: "Upload",
    method: "POST",
    endpoint: "https://example.com/upload",
    body,
  }) as HoppRESTRequest

describe("multipart file placeholders", () => {
  it("keeps imported file metadata through the data schema", () => {
    const result = FormDataKeyValue.safeParse({
      key: "contract",
      active: true,
      isFile: true,
      value: [],
      fileName: "contract.pdf",
      filePath: "/tmp/contract.pdf",
      fileReferences: [{ name: "contract.pdf", path: "/tmp/contract.pdf" }],
    })

    expect(result.success).toBe(true)
    if (!result.success) throw new Error(result.error.message)

    expect(result.data).toMatchObject({
      key: "contract",
      isFile: true,
      value: [],
      fileName: "contract.pdf",
      filePath: "/tmp/contract.pdf",
    })
  })

  it("detects active file entries without Blob content", () => {
    const request = makeRequest({
      contentType: "multipart/form-data",
      body: [
        { key: "text", active: true, isFile: false, value: "hello" },
        {
          key: "missing",
          active: true,
          isFile: true,
          value: [],
          fileName: "report.pdf",
          filePath: "/tmp/report.pdf",
        },
        {
          key: "inactive",
          active: false,
          isFile: true,
          value: [],
          fileName: "inactive.txt",
        },
        {
          key: "real",
          active: true,
          isFile: true,
          value: [new File(["abc"], "real.txt", { type: "text/plain" })],
        },
      ],
    })

    const files = collectUnresolvedMultipartFiles(request)
    expect(files).toEqual([
      {
        fieldKey: "missing",
        fileName: "report.pdf",
        sourcePath: "/tmp/report.pdf",
        contentType: undefined,
        entry: expect.objectContaining({ key: "missing", isFile: true }),
      },
    ])

    const error = getUnresolvedMultipartFileError(request)
    expect(error).not.toBeNull()
    expect(isUnresolvedMultipartFileError(error)).toBe(true)
    expect(error?.code).toBe("UNRESOLVED_MULTIPART_FILES")
    expect(error?.message).toContain("missing (report.pdf)")
  })

  it("does not block requests whose file entries contain Blobs", () => {
    const request = makeRequest({
      contentType: "multipart/form-data",
      body: [
        { key: "text", active: true, isFile: false, value: "hello" },
        {
          key: "file",
          active: true,
          isFile: true,
          value: [new File(["abc"], "upload.txt")],
        },
      ],
    })

    expect(collectUnresolvedMultipartFiles(request)).toEqual([])
    expect(getUnresolvedMultipartFileError(request)).toBeNull()
  })

  it("collects placeholders across folders for the import preview", () => {
    const collection = {
      name: "Imported collection",
      folders: [
        {
          name: "Documents",
          folders: [],
          requests: [
            makeRequest({
              contentType: "multipart/form-data",
              body: [
                {
                  key: "file",
                  active: true,
                  isFile: true,
                  value: [],
                  fileName: "nested.pdf",
                  filePath: "/tmp/nested.pdf",
                },
              ],
            }),
          ],
        },
      ],
      requests: [
        makeRequest({
          contentType: "multipart/form-data",
          body: [
            {
              key: "upload",
              active: true,
              isFile: true,
              value: [],
              fileName: "root.png",
            },
          ],
        }),
      ],
    } as unknown as HoppCollection

    const files = collectUnresolvedMultipartFilesInCollections([collection])
    expect(files).toHaveLength(2)
    expect(files[0]).toMatchObject({
      collectionName: "Imported collection",
      folderPath: [],
      requestName: "Upload",
      fieldKey: "upload",
      fileName: "root.png",
    })
    expect(files[1]).toMatchObject({
      collectionName: "Imported collection",
      folderPath: ["Documents"],
      requestName: "Upload",
      fieldKey: "file",
      fileName: "nested.pdf",
    })
  })
})
