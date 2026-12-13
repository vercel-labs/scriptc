import * as NodePath from "node:path";
const probe = () => {
  const member = { ...NodePath.posix };
  console.log("member", typeof member.join, Object.keys(member).length);
  const whole = { ...NodePath };
  console.log("whole", typeof whole.join, Object.keys(whole).length);
};
probe();
