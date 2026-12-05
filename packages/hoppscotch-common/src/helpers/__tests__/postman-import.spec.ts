import * as E from "fp-ts/Either"
import { describe, expect, it, vi } from "vitest"

vi.mock("../import-export/import", () => ({
  IMPORTER_INVALID_FILE_FORMAT: "importer_invalid_file_format",
}))

import { hoppPostmanImporter } from "../import-export/import/postman"

const postmanCollectionWithArrayHeader = JSON.stringify({
  info: {
    name: "Array Header Import",
    schema:
      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  item: [
    {
      name: "Import Array Header",
      request: {
        method: "GET",
        header: [
          {
            key: "Authorization",
            value: ["Basic xxxxx", "Basic xxxxxxxxxxxx="],
          },
          {
            key: "Content-Type",
            value: "application/x-www-form-urlencoded",
          },
        ],
        url: "https://echo.hoppscotch.io/get",
      },
    },
  ],
})

describe("Postman importer", () => {
  it("coerces array header values instead of crashing during import", async () => {
    const result = await hoppPostmanImporter([
      postmanCollectionWithArrayHeader,
    ])()

    expect(E.isRight(result)).toBe(true)

    if (E.isLeft(result)) {
      throw new Error("Expected Postman import to succeed")
    }

    expect(result.right[0].requests[0].headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "Authorization",
          value: "Basic xxxxx,Basic xxxxxxxxxxxx=",
          active: true,
        }),
        expect.objectContaining({
          key: "Content-Type",
          value: "application/x-www-form-urlencoded",
          active: true,
        }),
      ])
    )
  })

  it("preserves multipart file markers and recoverable local file references", async () => {
    const postmanCollectionWithFiles = JSON.stringify({
      info: {
        name: "Multipart File Import",
        schema:
          "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      item: [
        {
          name: "Upload contract",
          request: {
            method: "POST",
            header: [
              {
                key: "Content-Type",
                value: "multipart/form-data",
              },
            ],
            url: "https://example.com/upload",
            body: {
              mode: "formdata",
              formdata: [
                {
                  key: "note",
                  type: "text",
                  value: "please archive",
                },
                {
                  key: "upload",
                  type: "file",
                  src: "/Users/tester/Documents/contract.pdf",
                  contentType: "application/pdf",
                },
                {
                  key: "secondary",
                  type: "file",
                  src: [
                    "/tmp/photos/front.png",
                    "/tmp/photos/back.png",
                  ],
                  contentType: "image/png",
                },
                {
                  key: "legacy-text",
                  value: "old form field",
                },
                {
                  key: "disabled-file",
                  type: "file",
                  src: "/tmp/disabled.txt",
                  disabled: true,
                },
              ],
            },
          },
        },
      ],
    })

    const result = await hoppPostmanImporter([postmanCollectionWithFiles])()

    expect(E.isRight(result)).toBe(true)

    if (E.isLeft(result)) {
      throw new Error("Expected Postman file collection import to succeed")
    }

    const request = result.right[0].requests[0]
    expect(request.body.contentType).toBe("multipart/form-data")

    if (request.body.contentType !== "multipart/form-data") {
      throw new Error("Expected multipart body")
    }

    expect(request.body.body).toEqual([
      {
        key: "note",
        value: "please archive",
        active: true,
        isFile: false,
        contentType: undefined,
      },
      {
        key: "upload",
        active: true,
        contentType: "application/pdf",
        isFile: true,
        value: [],
        fileName: "contract.pdf",
        filePath: "/Users/tester/Documents/contract.pdf",
        fileReferences: [
          {
            name: "contract.pdf",
            path: "/Users/tester/Documents/contract.pdf",
          },
        ],
      },
      {
        key: "secondary",
        active: true,
        contentType: "image/png",
        isFile: true,
        value: [],
        fileName: "front.png",
        filePath: "/tmp/photos/front.png",
        fileReferences: [
          { name: "front.png", path: "/tmp/photos/front.png" },
          { name: "back.png", path: "/tmp/photos/back.png" },
        ],
      },
      {
        key: "legacy-text",
        value: "old form field",
        active: true,
        isFile: false,
        contentType: undefined,
      },
      {
        key: "disabled-file",
        active: false,
        contentType: undefined,
        isFile: true,
        value: [],
        fileName: "disabled.txt",
        filePath: "/tmp/disabled.txt",
        fileReferences: [
          { name: "disabled.txt", path: "/tmp/disabled.txt" },
        ],
      },
    ])
  })
})
