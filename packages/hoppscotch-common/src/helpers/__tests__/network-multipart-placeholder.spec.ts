import { lastValueFrom } from "rxjs"
import { describe, expect, it } from "vitest"
import { createRESTNetworkRequestStream } from "~/helpers/network"
import { UNRESOLVED_MULTIPART_FILE_ERROR } from "~/helpers/utils/multipartFiles"

describe("createRESTNetworkRequestStream multipart placeholders", () => {
  it("fails fast instead of sending an empty multipart body", async () => {
    const request = {
      method: "POST",
      endpoint: "https://example.com/upload",
      effectiveFinalURL: "https://example.com/upload",
      effectiveFinalHeaders: {},
      effectiveFinalParams: [],
      body: {
        contentType: "multipart/form-data",
        body: [
          {
            key: "upload",
            active: true,
            isFile: true,
            value: [],
            fileName: "contract.pdf",
            filePath: "/tmp/contract.pdf",
          },
        ],
      },
    } as any

    const [stream] = createRESTNetworkRequestStream(request)
    const response = await lastValueFrom(stream)

    expect(response.type).toBe("network_fail")
    if (response.type !== "network_fail") {
      throw new Error("Expected network fail")
    }

    expect((response.error as { code?: string }).code).toBe(
      UNRESOLVED_MULTIPART_FILE_ERROR
    )
  })
})
