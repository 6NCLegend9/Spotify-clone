import StatusActions from "./StatusActions";

// One layout for every "this didn't work" moment: the plain sentence is the
// headline, and the HTTP code sits beside it as a small seal for anyone who
// needs it (support, bug reports).
export default function StatusScreen({ code, name, title, message, actions, onRetry, children, as: Wrapper = "main" }) {
  // Inside a page that already has its own h1, this is a section heading.
  const Heading = Wrapper === "main" ? "h1" : "h2";
  return (
    <Wrapper className={`${Wrapper === "main" ? "page " : ""}status-screen text-white`}>
      <div className="status-body">
        <p className="status-seal" aria-label={`Error code ${code}${name ? `, ${name}` : ""}`}>
          <span aria-hidden="true">{code}</span>
        </p>
        <Heading className="status-title">{title}</Heading>
        <p className="status-message">{message}</p>
        <StatusActions actions={actions} onRetry={onRetry} />
        {children}
      </div>
    </Wrapper>
  );
}
