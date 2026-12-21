using System;
using System.Reflection;

namespace PlaydreamsTests
{
    // Resolves game-code (Assembly-CSharp) types/members by reflection, so a PlayMode test asmdef
    // needs no compile-time link to the predefined game assembly (which it can't reliably reference
    // in Unity 6). Calls the exact public static hooks the Unity MCP bridge drives — zero build coupling.
    public static class GameReflection
    {
        private static Assembly s_gameAssembly;

        public static Assembly GameAssembly
        {
            get
            {
                if ( s_gameAssembly == null )
                {
                    foreach ( Assembly a in AppDomain.CurrentDomain.GetAssemblies() )
                    {
                        if ( a.GetName().Name == "Assembly-CSharp" ) { s_gameAssembly = a; break; }
                    }
                }
                return s_gameAssembly;
            }
        }

        public static Type GetType( string typeName )
        {
            Assembly a = GameAssembly;
            return a == null ? null : a.GetType( typeName );
        }

        public static object CallStatic( string typeName, string methodName, params object[] args )
        {
            Type t = GetType( typeName );
            if ( t == null ) throw new InvalidOperationException( "GameReflection: type '" + typeName + "' not found in Assembly-CSharp." );

            Type[] argTypes = new Type[ args.Length ];
            for ( int i = 0 ; i < args.Length ; i++ ) argTypes[ i ] = args[ i ] == null ? typeof( object ) : args[ i ].GetType();

            MethodInfo m = t.GetMethod( methodName, BindingFlags.Public | BindingFlags.Static, null, argTypes, null )
                        ?? t.GetMethod( methodName, BindingFlags.Public | BindingFlags.Static );
            if ( m == null ) throw new InvalidOperationException( "GameReflection: static method '" + typeName + "." + methodName + "' not found." );
            return m.Invoke( null, args );
        }

        public static object GetStatic( string typeName, string memberName )
        {
            Type t = GetType( typeName );
            if ( t == null ) return null;
            PropertyInfo p = t.GetProperty( memberName, BindingFlags.Public | BindingFlags.Static );
            if ( p != null ) return p.GetValue( null, null );
            FieldInfo f = t.GetField( memberName, BindingFlags.Public | BindingFlags.Static );
            return f != null ? f.GetValue( null ) : null;
        }

        public static object GetInstance( object target, string memberName )
        {
            if ( target == null ) return null;
            Type t = target.GetType();
            PropertyInfo p = t.GetProperty( memberName, BindingFlags.Public | BindingFlags.Instance );
            if ( p != null ) return p.GetValue( target, null );
            FieldInfo f = t.GetField( memberName, BindingFlags.Public | BindingFlags.Instance );
            return f != null ? f.GetValue( target ) : null;
        }
    }
}
