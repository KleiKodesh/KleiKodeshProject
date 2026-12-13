namespace KitveiHakodesh.Core;

/// <summary>
/// An exception the service sends to the page as a typed error: the reply envelope carries <see cref="ErrorCode"/> and
/// <see cref="ErrorData"/> beside the message (RpcResponse.Err), so the page tells it by its code and reads its fields,
/// never by parsing the message.
/// </summary>
public interface ITypedServiceError
{
    string ErrorCode { get; }
    IReadOnlyDictionary<string, string> ErrorData { get; }
}
