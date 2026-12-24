import Foundation

struct TextbookSummary: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let fileName: String?
    let pageCount: Int
    let glossaryCount: Int?
}

struct VocabItem: Codable, Hashable {
    let jp: String
    let reading: String?
    let zh: String?
}

struct LectureEntry: Identifiable, Codable {
    let id: String
    let chunkIndex: Int
    let elapsedSec: Double
    let status: String
    let page: Int?
    let section: String?
    let textbookRef: String?
    let teacherExtras: [String]?
    let examAlerts: [String]?
    let vocab: [VocabItem]?
    let rawJa: String?
}

struct ConfusedRecord: Identifiable, Codable {
    let id: String
    let elapsedSec: Double
    let question: String?
    let page: Int?
    let explanation: String
}

struct BoardRecord: Identifiable, Codable {
    let id: String
    let elapsedSec: Double
    let page: Int?
    let summary: String
}

struct LectureSession: Identifiable, Codable {
    let id: String
    let title: String
    let bookId: String?
    let bookTitle: String?
    let status: String
    let currentPage: Int?
    let entries: [LectureEntry]?
    let confused: [ConfusedRecord]?
    let boards: [BoardRecord]?
}

struct HealthResponse: Codable {
    struct AsrHealth: Codable {
        let ok: Bool?
        let ready: Bool?
        let model: String?
        let error: String?
    }
    let ok: Bool
    let asr: AsrHealth?
    let booksCount: Int?
}

struct BooksResponse: Codable {
    let ok: Bool
    let books: [TextbookSummary]
}

struct SessionResponse: Codable {
    let ok: Bool
    let session: LectureSession
}

struct ConfusedResponse: Codable {
    let ok: Bool
    let confused: ConfusedRecord
}

struct BoardResponse: Codable {
    let ok: Bool
    let board: BoardRecord
}

struct FinishResponse: Codable {
    struct FinalNotes: Codable {
        let pageRange: String?
        let markdownFile: String?
        let telegramSummary: String?
    }
    let ok: Bool
    let finalNotes: FinalNotes?
}

enum LectureAPIError: LocalizedError {
    case invalidURL
    case httpError(Int, String)

    var errorDescription: String? {
        switch self {
        case .invalidURL: return "服务器地址无效"
        case .httpError(let code, let body): return "HTTP \(code): \(body.prefix(120))"
        }
    }
}

final class LectureAPI {
    var baseURL: String
    var apiToken: String

    init(baseURL: String, apiToken: String) {
        self.baseURL = baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        self.apiToken = apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func makeRequest(_ path: String, method: String = "GET", timeout: TimeInterval = 30) throws -> URLRequest {
        guard let url = URL(string: baseURL + path) else { throw LectureAPIError.invalidURL }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        if !apiToken.isEmpty {
            req.setValue("Bearer \(apiToken)", forHTTPHeaderField: "Authorization")
        }
        return req
    }

    private func send<T: Decodable>(_ req: URLRequest, as type: T.Type) async throws -> T {
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw LectureAPIError.httpError(0, "invalid-response")
        }
        guard (200...299).contains(http.statusCode) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw LectureAPIError.httpError(http.statusCode, text)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func health() async throws -> HealthResponse {
        let req = try makeRequest("/api/health", timeout: 8)
        return try await send(req, as: HealthResponse.self)
    }

    func fetchBooks() async throws -> [TextbookSummary] {
        let req = try makeRequest("/api/books", timeout: 15)
        return try await send(req, as: BooksResponse.self).books
    }

    func uploadTextbook(pdfData: Data, fileName: String, title: String) async throws {
        var req = try makeRequest("/api/books/upload", method: "POST", timeout: 90)
        req.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
        req.setValue(fileName.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "book.pdf", forHTTPHeaderField: "X-File-Name")
        req.setValue(title.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? title, forHTTPHeaderField: "X-Book-Title")
        req.httpBody = pdfData
        let (_, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw LectureAPIError.httpError((resp as? HTTPURLResponse)?.statusCode ?? 0, "upload-failed")
        }
    }

    func startSession(bookId: String?, title: String?) async throws -> LectureSession {
        var req = try makeRequest("/api/sessions/start", method: "POST", timeout: 15)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "bookId": bookId ?? "",
            "title": title ?? ""
        ]
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        return try await send(req, as: SessionResponse.self).session
    }

    func fetchSession(id: String) async throws -> LectureSession {
        let req = try makeRequest("/api/sessions/\(id)", timeout: 15)
        return try await send(req, as: SessionResponse.self).session
    }

    func uploadChunk(sessionId: String, chunkIndex: Int, elapsedSec: Int, fileURL: URL) async throws {
        let data = try Data(contentsOf: fileURL)
        var req = try makeRequest("/api/sessions/\(sessionId)/chunk", method: "POST", timeout: 90)
        req.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
        req.setValue(String(chunkIndex), forHTTPHeaderField: "X-Chunk-Index")
        req.setValue(String(elapsedSec), forHTTPHeaderField: "X-Elapsed-Sec")
        req.setValue(fileURL.pathExtension.isEmpty ? "m4a" : fileURL.pathExtension, forHTTPHeaderField: "X-File-Ext")
        req.httpBody = data
        let (respData, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            let txt = String(data: respData, encoding: .utf8) ?? ""
            throw LectureAPIError.httpError((resp as? HTTPURLResponse)?.statusCode ?? 0, txt)
        }
    }

    func triggerConfused(sessionId: String, elapsedSec: Int, question: String = "") async throws -> ConfusedRecord {
        var req = try makeRequest("/api/sessions/\(sessionId)/confused", method: "POST", timeout: 45)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "elapsedSec": elapsedSec,
            "question": question
        ])
        return try await send(req, as: ConfusedResponse.self).confused
    }

    func uploadBlackboard(sessionId: String, elapsedSec: Int, jpegData: Data, note: String = "") async throws -> BoardRecord {
        var req = try makeRequest("/api/sessions/\(sessionId)/board", method: "POST", timeout: 60)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "elapsedSec": elapsedSec,
            "note": note,
            "imageBase64": jpegData.base64EncodedString()
        ])
        return try await send(req, as: BoardResponse.self).board
    }

    func finishSession(sessionId: String) async throws -> FinishResponse {
        var req = try makeRequest("/api/sessions/\(sessionId)/finish", method: "POST", timeout: 120)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        return try await send(req, as: FinishResponse.self)
    }
}
